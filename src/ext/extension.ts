import * as path from 'path';
import * as vscode from 'vscode';
import { SCHEMA_FILENAME } from '../core/config';
import { ConfigService } from './configService';
import { Controller } from './controller';
import { openSettings } from './settingsPanel';
import { Surfaces, VIEW_ID } from './surfaces';

export interface AgentMultiViewApi {
  controller(): Controller;
}

export function activate(context: vscode.ExtensionContext): AgentMultiViewApi {
  const log = vscode.window.createOutputChannel('Agent Multi-View');
  const surfaces = new Surfaces(context, () => {
    const root = vscode.workspace.workspaceFolders?.find((f) => f.uri.scheme === 'file')?.uri.fsPath;
    const config = new ConfigService(root, path.join(context.extensionPath, 'schemas', SCHEMA_FILENAME), log);
    return new Controller(context, config, root, log);
  });

  const command = (name: string, run: (c: Controller) => unknown, reveal = true) =>
    vscode.commands.registerCommand(`agentMultiView.${name}`, async () => {
      if (reveal) await surfaces.reveal();
      await run(surfaces.controller);
    });

  context.subscriptions.push(
    log,
    surfaces,
    vscode.window.registerWebviewViewProvider(VIEW_ID, surfaces, { webviewOptions: { retainContextWhenHidden: true } }),
    command('open', () => undefined),
    ...[1, 2, 3, 4].map((id) => command(`focusQ${id}`, (c) => c.focusQuadrant(id))),
    command('toggleZoom', (c) => c.toggleZoom()),
    command('jumpToNextWaiting', (c) => c.jumpToNextWaiting()),
    command('quickApprove', (c) => c.quickApprove()),
    command('broadcast', (c) => c.broadcast()),
    command('increaseFont', (c) => c.globalFont(1)),
    command('decreaseFont', (c) => c.globalFont(-1)),
    command('resetProportions', (c) => c.resetProportions()),
    command('toggleDetach', (c) => c.toggleDetach(), false),
    command('openConfig', (c) => c.openConfig(), false),
    command('revokeTrust', (c) => c.revokeTrust(), false),
    command('openSettings', (c) => openSettings(context, c), false),
  );

  return { controller: () => surfaces.controller };
}

export function deactivate(): void {}
