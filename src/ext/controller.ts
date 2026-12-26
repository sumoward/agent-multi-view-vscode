import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import {
  Config, CONFIG_RELATIVE, effectiveFontSize, executionFingerprint, isBuiltInUnmodified, defaultProviders, paneOf,
  paneRequiresTrust, providerFor, shortProviderName, trustSummaryLines, withPane,
} from '../core/config';
import { createIsolatedWorktree, currentBranch, slugify, unifiedDiff } from '../core/git';
import { FromWebview, GlobalCommand, PaneCommand, ToWebview, ViewState } from '../core/protocol';
import { BellAlert, evaluateScreen } from '../core/scanner';
import { commandLine, safeCdCommand, shellKind } from '../core/shell';
import { footerSuffix, isFresh, PiStatus, readFreshStatus } from '../core/status';
import { ConfigService } from './configService';
import { Session } from './session';

const PANE_IDS = [1, 2, 3, 4];
const TRUST_KEY = 'trustedFingerprint';

interface Pane {
  session?: Session;
  spawnError?: string;
  attention?: { prompt: string; bell?: BellAlert };
  autoStartBlocked: boolean;
  piStatus?: PiStatus;
  /** Status written before this belongs to a replaced shell. */
  replacedAt?: number;
  /** The shell an agent was last launched into. */
  launchedIn?: Session;
  lastTail?: string;
  branch?: string;
  cwd?: string;
}

export const DIFF_SCHEME = 'agent-multi-view-diff';

export class Controller implements vscode.Disposable {
  private readonly panes = new Map<number, Pane>(PANE_IDS.map((id) => [id, { autoStartBlocked: false }]));
  private focused = 1;
  private viewFocused = false;
  private started = false;
  private post: ((m: ToWebview) => void) | undefined;
  private surfaceReady = false;
  private detachedElsewhere = false;
  private tick = 0;
  private timers: NodeJS.Timeout[] = [];
  private previous: Config;
  private readonly disposables: vscode.Disposable[] = [];
  private readonly diffs = new Map<string, string>();
  private readonly diffEmitter = new vscode.EventEmitter<vscode.Uri>();
  private readonly stateEmitter = new vscode.EventEmitter<ViewState>();
  readonly onState = this.stateEmitter.event;

  constructor(
    private readonly context: vscode.ExtensionContext,
    readonly config: ConfigService,
    private readonly root: string | undefined,
    private readonly log: vscode.OutputChannel,
  ) {
    this.previous = config.get();
    this.disposables.push(
      config.onChange((c) => this.applyConfig(c)),
      vscode.workspace.registerTextDocumentContentProvider(DIFF_SCHEME, {
        onDidChange: this.diffEmitter.event,
        provideTextDocumentContent: (uri) => this.diffs.get(uri.path) ?? '',
      }),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('terminal.integrated.fontFamily') || e.affectsConfiguration('editor.fontFamily')) this.refresh();
      }),
    );
  }

  private get shellPath(): string {
    return vscode.env.shell || (process.platform === 'win32' ? 'powershell.exe' : process.env.SHELL || '/bin/bash');
  }

  private resolveCwd(cwd: string): string {
    const base = this.root ?? os.homedir();
    return !cwd.trim() || cwd === '.' ? base : path.resolve(base, cwd);
  }

  private pane(id: number): Pane {
    return this.panes.get(id)!;
  }

  private visible(id: number, c = this.config.get()): boolean {
    return id <= c.layout.activeCount || c.window.zoomedPane === id;
  }

  // ---- surface ----

  attach(post: (m: ToWebview) => void): void {
    this.post = post;
    this.surfaceReady = false;
    this.start();
  }

  detachSurface(post: (m: ToWebview) => void): void {
    if (this.post !== post) return;
    this.post = undefined;
    this.surfaceReady = false;
    void this.setViewFocus(false);
  }

  setDetachedElsewhere(value: boolean): void {
    this.detachedElsewhere = value;
  }

  private start(): void {
    if (this.started) return;
    this.started = true;
    this.spawnVisible();
    this.timers.push(
      setInterval(() => this.scanAll(), 800),
      setInterval(() => this.poll(), 1000),
    );
    void this.refreshBranches();
  }

  async handle(m: FromWebview): Promise<void> {
    switch (m.type) {
      case 'ready':
        this.surfaceReady = true;
        this.refresh();
        for (const [id, p] of this.panes) if (p.session) this.post?.({ type: 'reset', id, data: p.session.snapshot() });
        this.post?.({ type: 'focus', id: this.focused });
        return;
      case 'input':
        this.pane(m.id)?.session?.write(m.data);
        return;
      case 'resize':
        this.pane(m.id)?.session?.resize(m.cols, m.rows);
        return;
      case 'focus':
        this.setFocused(m.id);
        return;
      case 'focusQuadrant':
        this.focusQuadrant(m.id);
        return;
      case 'viewFocus':
        return this.setViewFocus(m.focused);
      case 'count':
        this.setCount(m.count);
        return;
      case 'ratios':
        this.config.update((c) => ({
          ...c,
          layout: { ...c.layout, rowRatio: m.rowRatio, topColRatio: m.topColRatio, botColRatio: m.botColRatio },
        }), 200);
        return;
      case 'pane':
        return this.paneCommand(m.id, m.command);
      case 'global':
        return this.globalCommand(m.command);
    }
  }

  private async setViewFocus(focused: boolean): Promise<void> {
    this.viewFocused = focused;
    if (focused) this.setFocused(this.focused);
    await vscode.commands.executeCommand('setContext', 'agentMultiView.focused', focused);
  }

  private async paneCommand(id: number, command: PaneCommand): Promise<void> {
    if (command === 'activate') {
      this.setCount(id);
      this.focusQuadrant(id);
      return;
    }
    if (command !== 'fontDown' && command !== 'fontUp') this.setFocused(id);
    switch (command) {
      case 'menu': return this.showMenu(id);
      case 'launch': return this.launch(id);
      case 'worktree': return this.isolate(id);
      case 'diff': return this.diffGlance(id);
      case 'fontDown': return this.paneFont(id, -1);
      case 'fontUp': return this.paneFont(id, 1);
      case 'zoom': return this.toggleZoom(id);
      case 'rename': return this.rename(id);
      case 'approve': return this.approve(id);
      case 'deny': return this.deny(id);
    }
  }

  private async globalCommand(command: GlobalCommand): Promise<void> {
    const actions: Record<GlobalCommand, () => unknown> = {
      mode: () => this.toggleMode(),
      jump: () => this.jumpToNextWaiting(),
      quickApprove: () => this.quickApprove(),
      broadcast: () => this.broadcast(),
      fontDown: () => this.globalFont(-1),
      fontUp: () => this.globalFont(1),
      reset: () => this.resetProportions(),
      zoom: () => this.toggleZoom(this.focused),
      detach: () => this.toggleDetach(),
      json: () => this.openConfig(),
      settings: () => vscode.commands.executeCommand('agentMultiView.openSettings'),
    };
    await actions[command]?.();
  }

  // ---- layout actions ----

  setCount(n: number): void {
    this.config.update((c) => ({ ...c, layout: { ...c.layout, activeCount: n }, window: { ...c.window, zoomedPane: null } }));
  }

  toggleMode(): void {
    this.config.update((c) => ({ ...c, layout: { ...c.layout, mode: c.layout.mode === 'adaptive' ? 'fixed' : 'adaptive' } }));
  }

  globalFont(delta: number): void {
    this.config.update((c) => ({ ...c, font: { ...c.font, globalSize: c.font.globalSize + delta } }));
  }

  private paneFont(id: number, delta: number): void {
    this.config.update((c) => withPane(c, id, { fontDelta: paneOf(c, id).fontDelta + delta }));
  }

  resetProportions(): void {
    this.config.update((c) => ({ ...c, layout: { ...c.layout, rowRatio: 0.5, topColRatio: 0.5, botColRatio: 0.5 } }));
  }

  toggleZoom(id = this.focused): void {
    this.config.update((c) => ({ ...c, window: { ...c.window, zoomedPane: c.window.zoomedPane === id ? null : id } }));
  }

  toggleDetach(): void {
    this.config.update((c) => ({ ...c, window: { ...c.window, mode: c.window.mode === 'docked' ? 'windowed' : 'docked' } }));
  }

  async openConfig(): Promise<void> {
    const file = this.config.configPath;
    if (!file) {
      void vscode.window.showWarningMessage('Agent Multi-View: open a folder to create ' + CONFIG_RELATIVE);
      return;
    }
    this.config.flush();
    await vscode.window.showTextDocument(vscode.Uri.file(file), { preview: false });
  }

  // ---- focus & triage ----

  setFocused(id: number): void {
    const p = this.pane(id);
    if (p.attention?.bell) p.attention = undefined;
    if (this.focused === id) return this.refresh();
    this.focused = id;
    this.refresh();
  }

  focusQuadrant(id: number): void {
    const c = this.config.get();
    if (id < 1 || id > c.layout.activeCount) return;
    if (c.window.zoomedPane !== null && c.window.zoomedPane !== id) {
      this.config.update((x) => ({ ...x, window: { ...x.window, zoomedPane: null } }));
    }
    this.ensureSession(id);
    this.setFocused(id);
    this.post?.({ type: 'focus', id });
  }

  private activeIds(): number[] {
    return PANE_IDS.slice(0, this.config.get().layout.activeCount);
  }

  waitingIds(): number[] {
    return this.activeIds().filter((id) => this.pane(id).attention);
  }

  jumpToNextWaiting(): void {
    const ids = this.activeIds();
    const ordered = [...ids.filter((i) => i > this.focused), ...ids.filter((i) => i <= this.focused)];
    const next = ordered.find((i) => this.pane(i).attention);
    if (next) this.focusQuadrant(next);
  }

  private actionable(id: number): boolean {
    const p = this.pane(id);
    return (
      !!p.attention && !p.attention.bell && id <= this.config.get().layout.activeCount && !!p.session &&
      !p.session.exited && (p.autoStartBlocked || !p.piStatus || isFresh(p.piStatus))
    );
  }

  quickApprove(): Promise<void> {
    const id = this.actionable(this.focused) ? this.focused : this.activeIds().find((i) => this.actionable(i));
    return id ? this.approve(id) : Promise.resolve();
  }

  private async approve(id: number): Promise<void> {
    if (!this.actionable(id)) return;
    if (this.pane(id).autoStartBlocked) return this.launch(id);
    this.reply(id, 'y');
  }

  private deny(id: number): void {
    const p = this.pane(id);
    if (p.autoStartBlocked) {
      p.autoStartBlocked = false;
      this.clearAttention(id);
    } else {
      this.reply(id, 'n');
    }
  }

  private reply(id: number, answer: 'y' | 'n'): void {
    if (!this.actionable(id) || this.pane(id).autoStartBlocked) return;
    this.pane(id).session!.write(`${answer}\r`);
    this.clearAttention(id);
  }

  private markAttention(id: number, prompt: string, bell?: BellAlert): void {
    const p = this.pane(id);
    const changed = p.attention?.prompt !== prompt || !!p.attention?.bell !== !!bell;
    p.attention = { prompt, bell };
    if (changed) this.refresh();
  }

  private clearAttention(id: number): void {
    const p = this.pane(id);
    if (!p.attention) return;
    p.attention = undefined;
    this.refresh();
  }

  private onBell(id: number): void {
    const p = this.pane(id);
    const { enabled, bellTriggersAttention } = this.config.get().attention;
    if (!enabled || !bellTriggersAttention || (this.viewFocused && this.focused === id) || p.attention || !p.session) return;
    this.markAttention(id, 'Terminal bell — agent awaiting input', new BellAlert(p.session.recentLines(4)));
  }

  private scanAll(): void {
    const c = this.config.get();
    for (const id of this.activeIds()) {
      const p = this.pane(id);
      if (!p.session || (p.piStatus && !p.attention?.bell)) continue;
      const lines = p.session.recentLines(4);
      if (p.attention?.bell?.shouldClear(false, lines)) this.clearAttention(id);
      if (p.piStatus) continue;
      const tail = lines.join('\n');
      if (tail === p.lastTail) continue;
      p.lastTail = tail;
      if (p.autoStartBlocked) continue;
      const outcome = evaluateScreen(lines, c.attention, !!p.attention && !p.attention.bell);
      if (outcome.kind === 'approval') this.markAttention(id, outcome.prompt);
      else if (outcome.kind === 'clear') this.clearAttention(id);
    }
  }

  private poll(): void {
    const c = this.config.get();
    let dirty = false;
    for (const id of PANE_IDS) {
      const p = this.pane(id);
      const cfg = paneOf(c, id);
      const watches = cfg.statusFile !== null || cfg.provider === 'pi' || cfg.provider === 'herdr';
      let status =
        p.session && this.root && c.attention.enabled && id <= c.layout.activeCount && watches
          ? readFreshStatus(this.root, cfg.statusFile, id)
          : undefined;
      if (status && p.replacedAt && Date.parse(status.updatedAt!) < p.replacedAt) status = undefined;
      if (JSON.stringify(status) === JSON.stringify(p.piStatus)) continue;
      p.piStatus = status;
      dirty = true;
      if (p.autoStartBlocked) continue;
      if (status?.state === 'waiting_approval') {
        this.markAttention(id, status.prompt || 'Waiting for approval');
      } else {
        if (!p.attention?.bell) p.attention = undefined;
        if (!status) p.lastTail = undefined;
      }
    }
    if (dirty) this.refresh();
    if (++this.tick % 8 === 0) void this.refreshBranches();
  }

  private async refreshBranches(): Promise<void> {
    let dirty = false;
    await Promise.all(
      PANE_IDS.map(async (id) => {
        const cwd = paneOf(this.config.get(), id).cwd;
        const branch = await currentBranch(this.resolveCwd(cwd));
        if (cwd === paneOf(this.config.get(), id).cwd && this.pane(id).branch !== branch) {
          this.pane(id).branch = branch;
          dirty = true;
        }
      }),
    );
    if (dirty) this.refresh();
  }

  // ---- sessions ----

  private spawnVisible(): void {
    for (const id of PANE_IDS) {
      const p = this.pane(id);
      if (this.visible(id) && !p.session && !p.spawnError) this.spawn(id, true);
    }
  }

  private ensureSession(id: number): Session | undefined {
    const p = this.pane(id);
    if (!p.session || p.session.exited) this.spawn(id, false);
    return p.session;
  }

  private spawn(id: number, allowAutoStart: boolean): void {
    const p = this.pane(id);
    if (p.session) p.replacedAt = Date.now();
    p.session?.dispose();
    Object.assign(p, { session: undefined, spawnError: undefined, attention: undefined, autoStartBlocked: false, piStatus: undefined, lastTail: undefined });
    const cfg = paneOf(this.config.get(), id);
    p.cwd = this.resolveCwd(cfg.cwd);
    try {
      const session: Session = new Session(this.shellPath, p.cwd, this.context.extensionPath, {
        data: (chunk) => {
          if (p.session === session && this.surfaceReady) this.post?.({ type: 'data', id, data: chunk });
        },
        bell: () => {
          if (p.session === session) this.onBell(id);
        },
      });
      p.session = session;
    } catch (e) {
      p.spawnError = `Terminal unavailable in Q${id} (${e instanceof Error ? e.message : e})`;
      this.log.appendLine(p.spawnError);
    }
    if (this.surfaceReady) {
      this.post?.({ type: 'reset', id, data: p.spawnError ?? '' });
    }
    if (p.session && allowAutoStart && cfg.autoStart) {
      if (this.isPaneTrusted(id)) {
        void this.launch(id);
      } else {
        p.autoStartBlocked = true;
        this.markAttention(id, 'Auto-start blocked — click Review & Trust to run');
      }
    }
  }

  restart(id: number): void {
    this.spawn(id, true);
    this.refresh();
  }

  private clearBuffer(id: number): void {
    const p = this.pane(id);
    p.session?.clear();
    p.lastTail = undefined;
    if (!p.autoStartBlocked) this.clearAttention(id);
    this.post?.({ type: 'clear', id });
  }

  // ---- trust ----

  private isTrusted(c: Config): boolean {
    const fingerprint = executionFingerprint(c);
    return !fingerprint || this.context.workspaceState.get(TRUST_KEY) === fingerprint;
  }

  private isPaneTrusted(id: number, c = this.config.get()): boolean {
    return !paneRequiresTrust(c, id) || (vscode.workspace.isTrusted && this.isTrusted(c));
  }

  private async requestTrust(c: Config): Promise<boolean> {
    if (!vscode.workspace.isTrusted) {
      void vscode.window.showWarningMessage('Agent Multi-View: trust this workspace before running custom or auto-start commands.');
      return false;
    }
    if (this.isTrusted(c)) return true;
    const answer = await vscode.window.showWarningMessage(
      'Trust Agent Multi-View Commands?',
      {
        modal: true,
        detail:
          `This project's ${CONFIG_RELATIVE} defines custom or auto-start commands:\n\n` +
          trustSummaryLines(c, shellKind(this.shellPath)).join('\n') +
          '\n\nTrust this project to run exactly these commands? Trust is stored outside the repository and is revoked automatically if any command, argument, or directory changes.',
      },
      'Trust and Run',
    );
    if (answer !== 'Trust and Run') return false;
    await this.context.workspaceState.update(TRUST_KEY, executionFingerprint(c));
    return true;
  }

  async revokeTrust(): Promise<void> {
    await this.context.workspaceState.update(TRUST_KEY, undefined);
    void vscode.window.showInformationMessage(
      `Agent Multi-View: cleared saved auto-start and custom provider trust for '${vscode.workspace.name ?? 'this window'}'.`,
    );
  }

  async launch(id: number, restarted = false): Promise<void> {
    const c = this.config.get();
    if (!this.isPaneTrusted(id, c) && !(await this.requestTrust(c))) return;
    // The config may have changed while the trust prompt was open.
    if (executionFingerprint(c) !== executionFingerprint(this.config.get()) || !this.isPaneTrusted(id)) return;
    const session = this.ensureSession(id);
    if (!session) return;
    const line = commandLine(providerFor(c, id), session.kind);
    if (!line) return;
    await session.ready;
    // ConPTY cannot tell a custom prompt from a running program, so Windows only asks after an earlier launch.
    const canTell = process.platform !== 'win32' || this.pane(id).launchedIn === session;
    if (!restarted && canTell && session.isBusy()) {
      const answer = await vscode.window.showWarningMessage(
        `Q${id} is still running a program; the launch command would be typed into it.`,
        'Restart and Launch',
        'Send Anyway',
      );
      if (!answer) return;
      if (executionFingerprint(c) !== executionFingerprint(this.config.get()) || !this.isPaneTrusted(id)) return;
      // Re-enter so trust is checked again against the fresh shell.
      if (answer === 'Restart and Launch') {
        this.spawn(id, false);
        this.refresh();
        return this.launch(id, true);
      }
    }
    if (this.pane(id).session !== session) return;
    this.pane(id).autoStartBlocked = false;
    this.clearAttention(id);
    this.pane(id).launchedIn = session;
    session.write(`${line}\r`);
  }

  async broadcast(text?: string): Promise<void> {
    const ids = this.activeIds();
    const input = (text ?? (await vscode.window.showInputBox({
      title: 'Broadcast to Active Quadrants',
      prompt: `Send prompt or command simultaneously to all ${ids.length} active quadrant(s)`,
      ignoreFocusOut: true,
    })))?.trim();
    if (!input) return;
    await Promise.all(
      ids.map(async (id) => {
        const session = this.ensureSession(id);
        if (!session) return;
        await session.ready;
        session.write(`${input}\r`);
      }),
    );
  }

  // ---- pane menu ----

  private async showMenu(id: number): Promise<void> {
    const c = this.config.get();
    const pane = paneOf(c, id);
    const kind = shellKind(this.shellPath);
    type Item = vscode.QuickPickItem & { run?: () => unknown };
    const items: Item[] = Object.entries(c.defaults.providers).map(([key, spec]) => ({
      label: `$(${key === pane.provider ? 'check' : 'terminal'}) ${spec.label}${key in defaultProviders() && !isBuiltInUnmodified(key, spec) ? ' (custom cmd)' : ''}`,
      description: commandLine(spec, kind),
      run: () => this.config.update((x) => withPane(x, id, { provider: key })),
    }));
    items.push(
      { label: '', kind: vscode.QuickPickItemKind.Separator },
      { label: '$(edit) Rename Idea Label…', run: () => this.rename(id) },
      { label: '$(git-branch) Isolate in Git Worktree', run: () => this.isolate(id) },
      { label: '$(diff) Open Git Diff Glance', run: () => this.diffGlance(id) },
      { label: '$(clear-all) Clear Terminal Buffer', run: () => this.clearBuffer(id) },
      { label: '$(debug-restart) Restart Quadrant Shell', run: () => this.restart(id) },
    );
    const picked = await vscode.window.showQuickPick(items, { title: `Q${id} · ${pane.label}`, matchOnDescription: true });
    await picked?.run?.();
  }

  private async rename(id: number): Promise<void> {
    const current = paneOf(this.config.get(), id).label;
    const next = (await vscode.window.showInputBox({
      title: `Rename Quadrant ${id}`,
      prompt: `Idea / task label for Quadrant ${id} (saved to ${CONFIG_RELATIVE})`,
      value: current,
    }))?.trim();
    if (next && next !== current) this.config.update((c) => withPane(c, id, { label: next }));
  }

  private async isolate(id: number): Promise<void> {
    if (!this.root) {
      void vscode.window.showWarningMessage('Agent Multi-View: open a Git repository folder to create a worktree.');
      return;
    }
    const c = this.config.get();
    try {
      const { dir, branch } = await createIsolatedWorktree(this.root, id, paneOf(c, id).label, c.worktree);
      this.pane(id).branch = branch;
      const session = this.pane(id).session;
      const busy = !!session && this.pane(id).cwd !== dir && session.isBusy();
      this.config.update((x) => withPane(x, id, { cwd: dir }));
      this.refresh();
      const done = `Isolated Q${id} in worktree ${path.basename(dir)} (${branch})`;
      if (!busy) void vscode.window.showInformationMessage(done);
      else {
        void vscode.window
          .showWarningMessage(`${done}, but the program running in Q${id} is still in the old directory.`, 'Restart Quadrant')
          .then((answer) => answer && this.restart(id));
      }
    } catch (e) {
      void vscode.window.showWarningMessage(`Worktree failed: ${e instanceof Error ? e.message : e}`);
    }
  }

  private async diffGlance(id: number): Promise<void> {
    const dir = this.resolveCwd(paneOf(this.config.get(), id).cwd);
    const branch = (await currentBranch(dir)) ?? 'working-tree';
    const diff = await unifiedDiff(dir);
    const ext = /^(diff --git |@@ )/m.test(diff) ? 'diff' : 'txt';
    const uri = vscode.Uri.from({ scheme: DIFF_SCHEME, path: `/Q${id}-${slugify(branch) || 'diff'}.${ext}` });
    this.diffs.set(uri.path, diff || '# No Git repository in this directory.\n');
    this.diffEmitter.fire(uri);
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri), { preview: false });
  }

  // ---- state ----

  private applyConfig(c: Config): void {
    const prev = this.previous;
    this.previous = c;
    if (this.focused > c.layout.activeCount) this.focused = c.layout.activeCount;
    for (const id of PANE_IDS) {
      const p = this.pane(id);
      const a = paneOf(prev, id);
      const b = paneOf(c, id);
      const changed =
        JSON.stringify([prev.attention, a.provider, providerFor(prev, id), a.autoStart, a.statusFile, a.cwd, id <= prev.layout.activeCount]) !==
        JSON.stringify([c.attention, b.provider, providerFor(c, id), b.autoStart, b.statusFile, b.cwd, id <= c.layout.activeCount]);
      if (changed) {
        p.lastTail = undefined;
        p.piStatus = undefined;
        if (!p.autoStartBlocked) p.attention = undefined;
      }
      if (p.autoStartBlocked && (!b.autoStart || this.isPaneTrusted(id, c))) {
        p.autoStartBlocked = false;
        p.lastTail = undefined;
        p.attention = undefined;
      }
      const cwd = this.resolveCwd(b.cwd);
      if (p.session && p.cwd && cwd !== p.cwd) {
        p.cwd = cwd;
        const cd = safeCdCommand(cwd, p.session.kind);
        if (cd && !p.session.isBusy() && fs.existsSync(cwd)) p.session.write(`${cd}\r`);
        void this.refreshBranches();
      }
    }
    if (this.started) this.spawnVisible();
    this.refresh();
  }

  state(): ViewState {
    const c = this.config.get();
    const kind = shellKind(this.shellPath);
    const waiting = this.waitingIds();
    const panes = PANE_IDS.map((id) => {
      const p = this.pane(id);
      const cfg = paneOf(c, id);
      const spec = providerFor(c, id);
      const line = commandLine(spec, kind);
      const size = effectiveFontSize(c, id);
      const suffix = p.piStatus ? `${footerSuffix(p.piStatus)}  ·  ` : '';
      return {
        id,
        label: cfg.label,
        provider: shortProviderName(cfg.provider, spec),
        providerTooltip: `Provider: ${spec.label} — ${line} (click for menu)`,
        footerLeft: `${p.branch ? `⎇ ${p.branch}  ·  ` : ''}${line}  ·  ${cfg.cwd}`,
        footerRight: `${suffix}${size}pt`,
        fontSize: size,
        hint: `${cfg.label} · ${spec.label}`,
        attention: p.attention
          ? {
              prompt: p.attention.prompt,
              approve: p.attention.bell ? undefined : p.autoStartBlocked ? 'Review & Trust…' : 'Approve (y)',
              deny: p.attention.bell ? undefined : p.autoStartBlocked ? 'Skip' : 'Deny (n)',
            }
          : null,
      };
    });
    const short: Record<string, string> = { copilot: 'Copilot', claude: 'Claude', pi: 'Pi', herdr: 'Herdr' };
    const strip = c.panes.slice(0, c.layout.activeCount).map((pane) => {
      const mark = waiting.includes(pane.id) ? '⚠' : pane.id === this.focused ? '▸' : '·';
      return `${mark} [Q${pane.id}] ${pane.label} (${short[pane.provider] ?? providerFor(c, pane.id).label})`;
    }).join('   ');
    const col = Math.round(c.layout.topColRatio * 100);
    const row = Math.round(c.layout.rowRatio * 100);
    const terminal = vscode.workspace.getConfiguration('terminal.integrated').get<string>('fontFamily');
    const editor = vscode.workspace.getConfiguration('editor').get<string>('fontFamily');
    return {
      detachedElsewhere: this.detachedElsewhere,
      docked: c.window.mode === 'docked',
      activeCount: c.layout.activeCount,
      mode: c.layout.mode,
      twoPaneSplit: c.layout.twoPaneSplit,
      anchor: c.window.anchor,
      zoomed: c.window.zoomedPane,
      focused: this.focused,
      rowRatio: c.layout.rowRatio,
      topColRatio: c.layout.topColRatio,
      botColRatio: c.layout.botColRatio,
      syncCrosshair: c.layout.syncCrosshair,
      globalSize: c.font.globalSize,
      fontFamily: c.font.family || terminal || editor || 'monospace',
      waiting: waiting.length,
      strip,
      ratioText: `Split ${col}/${100 - col} H · ${row}/${100 - row} V  ·  ${CONFIG_RELATIVE}`,
      panes,
    };
  }

  refresh(): void {
    const state = this.state();
    void vscode.commands.executeCommand('setContext', 'agentMultiView.waiting', state.waiting > 0);
    if (this.surfaceReady) this.post?.({ type: 'state', state });
    this.stateEmitter.fire(state);
  }

  dispose(): void {
    this.timers.forEach(clearInterval);
    for (const p of this.panes.values()) p.session?.dispose();
    this.disposables.forEach((d) => d.dispose());
    this.diffEmitter.dispose();
    this.stateEmitter.dispose();
  }
}
