import * as vscode from 'vscode';
import { Config, CONFIG_RELATIVE, defaultProviders, SCHEMA_FILENAME } from '../core/config';
import { Controller } from './controller';
import { escapeHtml, page } from './html';

export const AGENTS_MD_SNIPPET = `## Agent Multi-View (VS Code Extension)
Live IDE layout and agent configuration lives in \`${CONFIG_RELATIVE}\`
(validated by \`.vscode/${SCHEMA_FILENAME}\`). Edits hot-reload immediately
without restarting running agents:
- Resize quadrants proportionally: edit \`layout.rowRatio\`, \`layout.topColRatio\`, \`layout.botColRatio\` (0.15–0.85), or \`layout.twoPaneSplit\` (\`"auto"\`, \`"horizontal"\`, \`"vertical"\`).
- Change font size: edit \`font.globalSize\` (8–24) or per-pane \`panes[i].fontDelta\`.
- Switch agents: set \`panes[i].provider\` to \`"copilot"\` (default), \`"claude"\`, \`"pi"\`, \`"herdr"\`, or a custom key in \`defaults.providers\`.
- Zoom, re-anchor, or detach: set \`window.zoomedPane\` (\`1\`–\`4\` or \`null\`), \`window.anchor\` (\`"bottom"\`, \`"right"\`, \`"left"\`, \`"top"\`), or \`window.mode\` (\`"docked"\`, \`"floating"\`, \`"windowed"\`).
`;

export interface SettingsForm {
  provider: string;
  copilot: string;
  claude: string;
  pi: string;
  herdr: string;
  activeCount: number;
  mode: Config['layout']['mode'];
  anchor: Config['window']['anchor'];
  globalSize: number;
  attention: boolean;
  bell: boolean;
}

type Message = { type: 'apply'; form: SettingsForm } | { type: 'open' | 'copy' | 'revoke' };

/** Writes the form into the JSON config without clobbering custom providers or args. */
export function applySettings(c: Config, f: SettingsForm): Config {
  const providers = { ...c.defaults.providers };
  for (const key of ['copilot', 'claude', 'pi', 'herdr'] as const) {
    const builtin = defaultProviders()[key];
    const existing = providers[key] ?? builtin;
    providers[key] = { label: existing.label, command: f[key].trim() || builtin.command, args: existing.args };
  }
  // Quadrants still on the old default follow the new one.
  const panes = c.panes.map((x) => (x.provider === c.defaults.provider ? { ...x, provider: f.provider } : x));
  return {
    ...c,
    panes,
    defaults: { provider: f.provider, providers },
    font: { ...c.font, globalSize: f.globalSize },
    layout: { ...c.layout, activeCount: f.activeCount, mode: f.mode },
    window: { ...c.window, anchor: f.anchor },
    attention: { ...c.attention, enabled: f.attention, bellTriggersAttention: f.bell },
  };
}

let panel: vscode.WebviewPanel | undefined;

export function openSettings(context: vscode.ExtensionContext, controller: Controller): void {
  if (panel) return panel.reveal();
  panel = vscode.window.createWebviewPanel('agentMultiView.settings', 'Agent Multi-View Settings', vscode.ViewColumn.Active, {
    enableScripts: true,
    localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'dist')],
  });
  const view = panel.webview;
  const render = () => (view.html = html(view, context.extensionUri, controller.config.get()));
  const sub = controller.config.onChange(render);
  panel.onDidDispose(() => {
    sub.dispose();
    panel = undefined;
  });
  view.onDidReceiveMessage(async (m: Message) => {
    if (m.type === 'apply') {
      controller.config.update((c) => applySettings(c, m.form), 0);
      render();
      void vscode.window.setStatusBarMessage('Agent Multi-View settings applied', 3000);
    } else if (m.type === 'open') {
      await controller.openConfig();
    } else if (m.type === 'copy') {
      await vscode.env.clipboard.writeText(AGENTS_MD_SNIPPET);
      void vscode.window.showInformationMessage('AGENTS.md snippet copied to the clipboard.');
    } else if (m.type === 'revoke') {
      await controller.revokeTrust();
    }
  });
  render();
}

function html(view: vscode.Webview, extensionUri: vscode.Uri, c: Config): string {
  const option = (value: string, selected: string) =>
    `<option value="${escapeHtml(value)}"${value === selected ? ' selected' : ''}>${escapeHtml(value)}</option>`;
  const select = (name: string, values: string[], selected: string) =>
    `<select name="${name}">${values.map((v) => option(v, selected)).join('')}</select>`;
  const row = (label: string, control: string) => `<label><span>${label}</span>${control}</label>`;
  const command = (label: string, key: string) =>
    row(label, `<input name="${key}" value="${escapeHtml(c.defaults.providers[key]?.command ?? key)}">`);
  const check = (name: string, label: string, on: boolean) =>
    `<label class="check"><input type="checkbox" name="${name}"${on ? ' checked' : ''}>${label}</label>`;
  const body = `<main class="settings">
<h1>Agent Multi-View</h1>
<form id="form">
${row('Default agent provider', select('provider', Object.keys(c.defaults.providers), c.defaults.provider))}
${command('GitHub Copilot command', 'copilot')}
${command('Claude command', 'claude')}
${command('Pi Agent command', 'pi')}
${command('Pi Swarm / Herdr command', 'herdr')}
<hr>
${row('Active quadrants (1–4)', `<input type="number" name="activeCount" min="1" max="4" value="${c.layout.activeCount}">`)}
${row('Grid layout mode', select('mode', ['adaptive', 'fixed'], c.layout.mode))}
${row('Docked panel edge', select('anchor', ['bottom', 'right', 'left', 'top'], c.window.anchor))}
${row('Global font size (pt)', `<input type="number" name="globalSize" min="${c.font.minSize}" max="${c.font.maxSize}" value="${c.font.globalSize}">`)}
${check('attention', 'Highlight quadrants awaiting approval ([y/N], Allow?, Pi status)', c.attention.enabled)}
${check('bell', 'Trigger attention when an unfocused terminal rings bell (\\a)', c.attention.bellTriggersAttention)}
<div class="actions"><button type="submit" class="primary">Apply</button></div>
</form>
<hr>
<p>Agent-native live config: edit <code>${CONFIG_RELATIVE}</code> directly — changes hot-reload immediately.</p>
<div class="actions">
<button data-action="open">Open ${CONFIG_RELATIVE}</button>
<button data-action="copy">Copy AGENTS.md Snippet</button>
<button data-action="revoke">Revoke Auto-Start Trust</button>
</div></main>`;
  return page(view, extensionUri, ['webview.css'], 'settings.js', body);
}
