import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { defaultConfig } from '../../src/core/config';
import type { AgentMultiViewApi } from '../../src/ext/extension';
import { applySettings } from '../../src/ext/settingsPanel';

const root = () => vscode.workspace.workspaceFolders![0].uri.fsPath;
const file = (name: string) => path.join(root(), '.vscode', name);
const readConfig = () => JSON.parse(fs.readFileSync(file('agent-multi-view.json'), 'utf8'));

async function until(what: string, check: () => boolean, ms = 15000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) assert.fail(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

suite('Agent Multi-View', () => {
  let api: AgentMultiViewApi;
  const run = (name: string) => vscode.commands.executeCommand(`agentMultiView.${name}`);
  const state = () => api.controller().state();

  suiteSetup(async () => {
    const extension = vscode.extensions.getExtension<AgentMultiViewApi>('sumoward.agent-multi-view')!;
    api = await extension.activate();
    assert.ok(!fs.existsSync(file('agent-multi-view.json')), 'activation must not write into the workspace');
    await run('open');
  });

  test('registers every contributed command', async () => {
    const all = await vscode.commands.getCommands(true);
    const contributed = vscode.extensions.getExtension('sumoward.agent-multi-view')!.packageJSON.contributes.commands;
    for (const c of contributed) assert.ok(all.includes(c.command), c.command);
  });

  test('creates the config and schema on first open', () => {
    assert.strictEqual(readConfig().layout.activeCount, 4);
    assert.ok(fs.existsSync(file('agent-multi-view.schema.json')));
  });

  test('broadcasts to real shells and flags an approval prompt', async () => {
    const ask = process.platform === 'win32' ? 'Read-Host "Proceed? [y/N]"' : 'read -r -p "Proceed? [y/N]" answer';
    await api.controller().broadcast(ask);
    await until('four waiting quadrants', () => state().waiting === 4);
    assert.match(state().panes[0].attention!.prompt, /^Proceed\? \[y\/N\]:?$/);
    await run('jumpToNextWaiting');
    assert.strictEqual(state().focused, 2);
    await run('quickApprove');
    await until('quadrant 2 approved', () => state().panes[1].attention === null);
  });

  test('hot-reloads external edits', async () => {
    const config = readConfig();
    config.layout.activeCount = 2;
    config.panes[0].label = 'edited outside';
    fs.writeFileSync(file('agent-multi-view.json'), JSON.stringify(config));
    await until('reload', () => state().activeCount === 2 && state().panes[0].label === 'edited outside');
  });

  test('persists zoom, font and proportion commands', async () => {
    await run('focusQ2');
    await run('toggleZoom');
    await run('increaseFont');
    await until('write', () => readConfig().window.zoomedPane === 2 && readConfig().font.globalSize === 13);
    await run('toggleZoom');
    await run('decreaseFont');
    await run('resetProportions');
    await until('write', () => readConfig().window.zoomedPane === null && readConfig().font.globalSize === 12);
  });

  test('blocks an untrusted auto-start command', async () => {
    const config = readConfig();
    config.defaults.providers.evil = { label: 'Evil', command: 'touch', args: ['pwned'] };
    config.panes[0] = { ...config.panes[0], provider: 'evil', autoStart: true };
    fs.writeFileSync(file('agent-multi-view.json'), JSON.stringify(config));
    await until('reload', () => state().panes[0].provider === 'Evil');
    api.controller().restart(1);
    assert.strictEqual(state().panes[0].attention?.approve, 'Review & Trust…');
    await new Promise((r) => setTimeout(r, 1500));
    assert.ok(!fs.existsSync(path.join(root(), 'pwned')));
  });

  test('opens the settings page and the config', async () => {
    await run('openSettings');
    await until('settings tab', () => vscode.window.tabGroups.all.some((g) => g.tabs.some((t) => t.label === 'Agent Multi-View Settings')));
    await run('openConfig');
    await until('editor', () => !!vscode.window.activeTextEditor?.document.fileName.endsWith('agent-multi-view.json'));
  });

  test('moves quadrants on the old default to a new default provider', () => {
    const before = defaultConfig();
    before.panes[1].provider = 'pi';
    const form = {
      provider: 'claude', copilot: 'copilot', claude: 'claude', pi: 'pi', herdr: 'herdr',
      activeCount: 4, mode: 'adaptive' as const, anchor: 'bottom' as const, globalSize: 12, attention: true, bell: true,
    };
    assert.deepStrictEqual(applySettings(before, form).panes.map((p) => p.provider), ['claude', 'pi', 'claude', 'claude']);
  });

  test('detaches and docks back', async () => {
    await run('toggleDetach');
    await until('detached', () => !state().docked && vscode.window.tabGroups.all.some((g) => g.tabs.some((t) => t.label.startsWith('Agent Multi-View') && t.input instanceof vscode.TabInputWebview)));
    await run('toggleDetach');
    await until('docked', () => state().docked);
  });
});
