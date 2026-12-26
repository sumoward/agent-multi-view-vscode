import * as vscode from 'vscode';
import { Anchor, Config } from '../core/config';
import { FromWebview, ToWebview, ViewState } from '../core/protocol';
import { Controller } from './controller';
import { page } from './html';

export const VIEW_ID = 'agentMultiView.view';
const PANEL_TYPE = 'agentMultiView.window';

const ANCHOR_COMMANDS: Record<Anchor, string> = {
  bottom: 'workbench.action.positionPanelBottom',
  right: 'workbench.action.positionPanelRight',
  left: 'workbench.action.positionPanelLeft',
  top: 'workbench.action.positionPanelTop',
};

/** Hosts the grid either docked (panel view) or detached (editor tab moved into its own window). */
export class Surfaces implements vscode.WebviewViewProvider, vscode.Disposable {
  private view: vscode.WebviewView | undefined;
  private panel: vscode.WebviewPanel | undefined;
  private anchor: Anchor = 'bottom';
  private mode: Config['window']['mode'] = 'docked';
  private readonly disposables: vscode.Disposable[] = [];
  private controllerInstance: Controller | undefined;
  private disposing = false;

  constructor(private readonly context: vscode.ExtensionContext, private readonly createController: () => Controller) {}

  /** Created on first use so that merely installing the extension writes nothing into workspaces. */
  get controller(): Controller {
    if (!this.controllerInstance) {
      this.controllerInstance = this.createController();
      this.disposables.push(
        this.controllerInstance.config.onChange((c) => void this.applyWindow(c)),
        this.controllerInstance.onState((s) => this.decorate(s)),
      );
      void this.applyWindow(this.controllerInstance.config.get());
    }
    return this.controllerInstance;
  }

  private bind(webview: vscode.Webview): (m: ToWebview) => void {
    webview.options = { enableScripts: true, localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'dist')] };
    const post = (m: ToWebview) => void webview.postMessage(m);
    webview.onDidReceiveMessage((m: FromWebview) => this.controller.handle(m));
    return post;
  }

  private gridHtml(webview: vscode.Webview): string {
    return page(webview, this.context.extensionUri, ['xterm.css', 'webview.css'], 'webview.js', '<div id="app"></div>');
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    const post = this.bind(view.webview);
    const controller = this.controller;
    const show = () => {
      if (this.panel) {
        view.webview.html = page(view.webview, this.context.extensionUri, ['webview.css'], undefined,
          '<div class="detached"><h2>Agent Multi-View is in its own window</h2><a class="button" href="command:agentMultiView.toggleDetach">Dock back</a></div>');
        view.webview.options = { ...view.webview.options, enableCommandUris: ['agentMultiView.toggleDetach'] };
      } else {
        view.webview.html = this.gridHtml(view.webview);
        controller.attach(post);
      }
    };
    show();
    this.redock = show;
    view.onDidDispose(() => {
      this.view = undefined;
      this.redock = undefined;
      controller.detachSurface(post);
    });
    this.decorate(controller.state());
  }

  private redock: (() => void) | undefined;

  async reveal(): Promise<void> {
    void this.controller;
    if (this.panel) return this.panel.reveal();
    await vscode.commands.executeCommand(`${VIEW_ID}.focus`);
  }

  private async detach(): Promise<void> {
    if (this.panel) return;
    const panel = vscode.window.createWebviewPanel(PANEL_TYPE, 'Agent Multi-View', vscode.ViewColumn.Active, {
      retainContextWhenHidden: true,
    });
    this.panel = panel;
    panel.iconPath = vscode.Uri.joinPath(this.context.extensionUri, 'media', 'pluginIcon.svg');
    const post = this.bind(panel.webview);
    panel.webview.html = this.gridHtml(panel.webview);
    this.redock?.();
    this.controller.attach(post);
    panel.onDidDispose(() => {
      this.panel = undefined;
      if (this.disposing) return;
      this.controller.detachSurface(post);
      this.redock?.();
      if (this.controller.config.get().window.mode !== 'docked') {
        this.mode = 'docked';
        this.controller.config.update((c) => ({ ...c, window: { ...c.window, mode: 'docked' } }));
      }
    });
    panel.reveal();
    await vscode.commands.executeCommand('workbench.action.moveEditorToNewWindow');
  }

  private async applyWindow(c: Config): Promise<void> {
    if (c.window.anchor !== this.anchor) {
      this.anchor = c.window.anchor;
      await vscode.commands.executeCommand(ANCHOR_COMMANDS[c.window.anchor]);
    }
    if (c.window.mode === this.mode) return;
    this.mode = c.window.mode;
    if (c.window.mode === 'docked') {
      this.panel?.dispose();
      await vscode.commands.executeCommand(`${VIEW_ID}.focus`);
    } else {
      await this.detach();
    }
  }

  private decorate(s: ViewState): void {
    const badge = s.waiting > 0 ? { value: s.waiting, tooltip: `${s.waiting} quadrant(s) awaiting approval` } : undefined;
    if (this.view) this.view.badge = badge;
    if (this.panel) this.panel.title = s.waiting > 0 ? `Agent Multi-View (${s.waiting})` : 'Agent Multi-View';
  }

  dispose(): void {
    this.disposing = true;
    this.panel?.dispose();
    this.disposables.forEach((d) => d.dispose());
    this.controllerInstance?.dispose();
    this.controllerInstance?.config.dispose();
  }
}
