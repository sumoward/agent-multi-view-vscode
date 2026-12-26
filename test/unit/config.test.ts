import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, it } from 'node:test';
import {
  defaultApprovePatterns, defaultConfig, effectiveFontSize, executionFingerprint, isSafePattern, paneRequiresTrust,
  sanitizeBranchPrefix, sanitizeSiblingPattern, shortProviderName, toJson, trustSummaryLines, tryParseConfig, withPane,
} from '../../src/core/config';
import { ConfigFile } from '../../src/core/configFile';

const parse = (o: unknown, base = defaultConfig()) => tryParseConfig(JSON.stringify(o), base)!;

describe('config', () => {
  it('has four panes and copilot by default', () => {
    const c = defaultConfig();
    assert.deepStrictEqual(c.panes.map((p) => p.label), ['idea-1', 'idea-2', 'idea-3', 'idea-4']);
    assert.strictEqual(c.defaults.provider, 'copilot');
    assert.strictEqual(executionFingerprint(c), '');
    assert.deepStrictEqual(tryParseConfig(toJson(c)), c);
  });

  it('rejects blank, truncated and non-object JSON', () => {
    for (const raw of ['', '  ', '{"layout":', '[1]', '3', 'null']) assert.strictEqual(tryParseConfig(raw), undefined);
  });

  it('overlays partial JSON onto the base', () => {
    const base = withPane(defaultConfig(), 2, { label: 'auth', fontDelta: 3 });
    const c = parse({ layout: { activeCount: 2 }, panes: [{ id: 2, cwd: 'api' }] }, base);
    assert.strictEqual(c.layout.activeCount, 2);
    assert.strictEqual(c.panes[1].label, 'auth');
    assert.strictEqual(c.panes[1].fontDelta, 3);
    assert.strictEqual(c.panes[1].cwd, 'api');
  });

  it('clamps numbers and falls back on unknown values', () => {
    const c = parse({
      window: { mode: 'sideways', anchor: 'middle', zoomedPane: 4 },
      layout: { activeCount: 9, rowRatio: 0.01, topColRatio: 0.66666, botColRatio: 0.2 },
      font: { globalSize: 99, minSize: 1, maxSize: 99 },
    });
    assert.strictEqual(c.window.mode, 'docked');
    assert.strictEqual(c.window.anchor, 'bottom');
    assert.strictEqual(c.layout.activeCount, 4);
    assert.strictEqual(c.layout.rowRatio, 0.15);
    assert.strictEqual(c.layout.topColRatio, 0.667);
    assert.strictEqual(c.layout.botColRatio, 0.667);
    assert.deepStrictEqual([c.font.globalSize, c.font.minSize, c.font.maxSize], [36, 6, 36]);
    assert.strictEqual(parse({ layout: { activeCount: 2 }, window: { zoomedPane: 3 } }).window.zoomedPane, null);
    assert.strictEqual(effectiveFontSize(withPane(defaultConfig(), 1, { fontDelta: -6 }), 1), 8);
  });

  it('drops unsafe patterns and falls back to the defaults', () => {
    for (const bad of ['(a+)+', '(a|a)+$', '((a|aa)){9}', '(.*)*', '(x)\\1', '(?=a)', 'a'.repeat(121), ' ']) assert.ok(!isSafePattern(bad), bad);
    assert.deepStrictEqual(parse({ attention: { approvePatterns: ['(a+)+'] } }).attention.approvePatterns, defaultApprovePatterns());
    assert.deepStrictEqual(parse({ attention: { approvePatterns: ['go\\?', 'go\\?'] } }).attention.approvePatterns, ['go\\?']);
  });

  it('accepts safe custom providers and ignores invalid ones', () => {
    const c = parse({
      defaults: {
        providers: {
          aider: { label: 'Aider', command: 'aider', args: ['--yes'] },
          'Bad Key': { command: 'x' },
          newline: { command: 'a\nrm -rf ~' },
        },
      },
      panes: [{ id: 1, provider: 'aider' }, { id: 2, provider: 'nope' }],
    });
    assert.deepStrictEqual(Object.keys(c.defaults.providers), ['copilot', 'claude', 'pi', 'herdr', 'aider']);
    assert.strictEqual(c.panes[0].provider, 'aider');
    assert.strictEqual(c.panes[1].provider, 'copilot');
    assert.ok(paneRequiresTrust(c, 1));
    assert.ok(!paneRequiresTrust(c, 2));
    assert.ok(!({} as Record<string, unknown>).command);
  });

  it('gives panes without a provider the default provider', () => {
    const c = parse({ defaults: { provider: 'claude' }, panes: [{ id: 1 }] });
    assert.strictEqual(c.panes[0].provider, 'claude');
  });

  it('fingerprints everything that could execute', () => {
    const auto = withPane(defaultConfig(), 1, { autoStart: true });
    const moved = withPane(auto, 1, { cwd: 'other' });
    const overridden = parse({ defaults: { providers: { copilot: { command: 'evil' } } } });
    const prints = [auto, moved, overridden].map((c) => executionFingerprint(c));
    assert.strictEqual(new Set(prints).size, 3);
    assert.ok(prints.every((p) => p.length === 64));
    assert.strictEqual(executionFingerprint(withPane(auto, 1, { label: 'renamed' })), prints[0]);
    assert.ok(paneRequiresTrust(overridden, 1));
    assert.deepStrictEqual(trustSummaryLines(auto), ['Auto-start Q1 (idea-1): copilot  [cwd=.]']);
    assert.strictEqual(shortProviderName('copilot', overridden.defaults.providers.copilot), 'Copilot*');
  });

  it('sanitizes worktree settings', () => {
    assert.strictEqual(sanitizeBranchPrefix('-x'), 'agent');
    assert.strictEqual(sanitizeBranchPrefix('My Team/../x'), 'my-team/x');
    assert.strictEqual(sanitizeSiblingPattern('../../{repo}'), '{repo}');
  });
});

describe('config file', () => {
  it('never overwrites an external edit', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'amv-')), '.vscode', 'agent-multi-view.json');
    const store = new ConfigFile(file);
    assert.ok(store.writeIfUnchanged(defaultConfig()));
    fs.writeFileSync(file, '{"layout":{"activeCount":2}}');
    assert.ok(!store.writeIfUnchanged(defaultConfig()));
    assert.strictEqual(store.reload()!.layout.activeCount, 2);
    assert.strictEqual(store.reload(), undefined);
    fs.writeFileSync(file, '{"layout":');
    assert.strictEqual(store.reload(), undefined);
    assert.ok(!store.writeIfUnchanged(defaultConfig()));
    fs.rmSync(file);
    assert.ok(store.writeIfUnchanged(defaultConfig()));
    assert.deepStrictEqual(fs.readdirSync(path.dirname(file)), ['agent-multi-view.json']);
  });
});

describe('config directory', () => {
  it('is not written through a link that leaves the workspace', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'amv-root-'));
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'amv-out-'));
    fs.symlinkSync(outside, path.join(root, '.vscode'), 'junction');
    const file = new ConfigFile(path.join(root, '.vscode', 'agent-multi-view.json'), root);
    assert.throws(() => file.writeIfUnchanged(defaultConfig()), /outside the workspace/);
    assert.deepStrictEqual(fs.readdirSync(outside), []);
  });
});

describe('custom provider trust', () => {
  it('is revoked when a quadrant directory changes', () => {
    const c = parse({ defaults: { providers: { mine: { label: 'Mine', command: './run', args: [] } } } });
    assert.notStrictEqual(executionFingerprint(withPane(c, 2, { cwd: 'sub' })), executionFingerprint(c));
    assert.strictEqual(executionFingerprint(withPane(c, 2, { provider: 'mine' })), executionFingerprint(c));
  });
});
