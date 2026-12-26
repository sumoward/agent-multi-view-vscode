import * as assert from 'assert';
import { execFileSync, execSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, it } from 'node:test';
import { defaultConfig } from '../../src/core/config';
import { createIsolatedWorktree, currentBranch, unifiedDiff } from '../../src/core/git';
import { BellAlert, evaluateScreen } from '../../src/core/scanner';
import { commandLine, safeCdCommand, shellKind } from '../../src/core/shell';
import { footerSuffix, readFreshStatus, resolveSafeStatusPath } from '../../src/core/status';

const attention = defaultConfig().attention;
const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'amv-')));

describe('scanner', () => {
  it('matches approval prompts at the bottom only', () => {
    assert.deepStrictEqual(evaluateScreen(['\x1b[33mProceed? [y/N]\x1b[0m'], attention, false), { kind: 'approval', prompt: 'Proceed? [y/N]' });
    assert.deepStrictEqual(evaluateScreen(['Allow?', '> '], attention, false), { kind: 'approval', prompt: 'Allow? >' });
    assert.deepStrictEqual(evaluateScreen(['Proceed? [y/N]', 'y', 'installing dependencies'], attention, true), { kind: 'clear' });
    assert.deepStrictEqual(evaluateScreen(['hello'], attention, false), { kind: 'unchanged' });
    assert.deepStrictEqual(evaluateScreen(['(y/n)'], { ...attention, enabled: false }, true), { kind: 'clear' });
  });

  it('clears a bell alert on focus or new output, not on reflow', () => {
    const bell = new BellAlert(['one two']);
    assert.ok(!bell.shouldClear(false, ['one', 'two']));
    assert.ok(bell.shouldClear(false, ['three']));
    assert.ok(bell.shouldClear(true));
  });
});

describe('shell', () => {
  it('quotes per shell', () => {
    const spec = { command: '/opt/my agent', args: ["it's", '-v'] };
    assert.strictEqual(commandLine(spec), `'/opt/my agent' 'it'\\''s' '-v'`);
    assert.strictEqual(commandLine(spec, 'powershell'), `& '/opt/my agent' 'it''s' '-v'`);
    assert.strictEqual(commandLine(spec, 'cmd'), `"/opt/my agent" "it's" "-v"`);
    assert.strictEqual(safeCdCommand("/a'b"), `cd -- '/a'\\''b'`);
    assert.strictEqual(safeCdCommand('C:\\x', 'powershell'), `Set-Location -LiteralPath 'C:\\x'`);
    assert.strictEqual(safeCdCommand('a\nb'), undefined);
    assert.strictEqual(safeCdCommand('x\u2019;calc', 'powershell'), "Set-Location -LiteralPath 'x\u2019\u2019;calc'");
    assert.strictEqual(shellKind('C:\\Windows\\System32\\cmd.exe', 'win32'), 'cmd');
    assert.strictEqual(shellKind('C:\\Program Files\\Git\\bin\\bash.exe', 'win32'), 'posix');
    assert.strictEqual(shellKind('/usr/bin/pwsh', 'linux'), 'powershell');
  });
});

describe('cmd quoting', () => {
  it('passes %VAR% and backslashes through literally', { skip: process.platform !== 'win32' }, () => {
    for (const value of ['%PATH%', 'C:\\a\\%x', 'C:\\my dir\\']) {
      const line = commandLine({ command: 'node', args: ['-e', 'process.stdout.write(process.argv[1])', value] }, 'cmd');
      assert.strictEqual(execSync(line, { shell: 'cmd.exe' }).toString(), value);
    }
  });

  it('doubles backslashes before an inserted quote', () => {
    assert.strictEqual(commandLine({ command: 'x', args: ['a\\%b', 'c d\\'] }, 'cmd'), 'x "a\\\\"^%"b" "c d\\\\"');
  });
});

describe('status file', () => {
  const write = (file: string, body: object) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(body));
  };

  it('reads fresh status and ignores stale, oversized and undated files', () => {
    const root = tmp();
    const file = path.join(root, '.vscode', 'agent-multi-view-status-q1.json');
    const now = Date.parse('2026-01-01T00:05:00Z');
    write(file, { state: 'WAITING_APPROVAL', prompt: 'ok?', updatedAt: '2026-01-01T00:00:00Z', costUsd: 0.5, tokens: 12 });
    const status = readFreshStatus(root, null, 1, '', now)!;
    assert.strictEqual(footerSuffix(status), 'waiting_approval · $0.5000 · 12tok');
    assert.strictEqual(readFreshStatus(root, null, 1, '', now + 6 * 60_000), undefined);
    write(file, { state: 'done' });
    assert.strictEqual(readFreshStatus(root, null, 1, '', now), undefined);
    write(file, { state: 'done', updatedAt: '2026-01-01T00:00:00Z', pad: 'x'.repeat(9000) });
    assert.strictEqual(readFreshStatus(root, null, 1, '', now), undefined);
  });

  it('confines paths, including through symlinks', () => {
    const root = tmp();
    const outside = tmp();
    assert.strictEqual(resolveSafeStatusPath(root, '../x.json', 1, ''), undefined);
    assert.strictEqual(resolveSafeStatusPath(root, '/etc/passwd', 1, ''), undefined);
    write(path.join(outside, 's.json'), { state: 'done', updatedAt: new Date().toISOString() });
    fs.symlinkSync(path.join(outside, 's.json'), path.join(root, 'link.json'));
    assert.strictEqual(readFreshStatus(root, 'link.json', 1, ''), undefined);
    const home = tmp();
    const cached = path.join(home, '.cache', 'pi-agent', 's.json');
    write(cached, { state: 'done', updatedAt: new Date().toISOString() });
    assert.strictEqual(readFreshStatus(root, cached, 1, home)?.state, 'done');
  });
});

describe('git', () => {
  it('creates, reuses and diffs an isolated worktree', async () => {
    const parent = tmp();
    const repo = path.join(parent, 'My Repo');
    fs.mkdirSync(repo);
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args]);
    git('init', '-b', 'main');
    fs.writeFileSync(path.join(repo, 'a.txt'), 'one\n');
    git('add', 'a.txt');
    assert.match(await unifiedDiff(repo), /\+one/);
    git('commit', '-m', 'init');
    assert.strictEqual(await currentBranch(repo), 'main');
    assert.match(await unifiedDiff(repo), /No tracked changes yet/);

    const config = defaultConfig().worktree;
    const first = await createIsolatedWorktree(repo, 2, 'Fix Login!', config);
    assert.deepStrictEqual(first, { dir: path.join(parent, 'my-repo-q2-fix-login'), branch: 'agent/q2-fix-login' });
    assert.deepStrictEqual(await createIsolatedWorktree(repo, 2, 'Fix Login!', config), first);

    fs.writeFileSync(path.join(first.dir, 'a.txt'), 'two\n');
    assert.match(await unifiedDiff(first.dir), /\+two/);

    fs.mkdirSync(path.join(parent, 'my-repo-q3-taken'));
    await assert.rejects(createIsolatedWorktree(repo, 3, 'taken', config), /not a registered worktree/);
  });
});
