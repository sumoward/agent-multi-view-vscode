import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as pty from '@lydell/node-pty';
import { SerializeAddon } from '@xterm/addon-serialize';
import { Terminal } from '@xterm/headless';
import { ShellKind, shellKind } from '../core/shell';

export interface SessionEvents {
  data(chunk: string): void;
  bell(): void;
}

let helperFixed = false;

/** posix_spawn needs the executable bit, which not every install path preserves. */
function fixSpawnHelper(extensionPath: string): void {
  if (helperFixed || process.platform !== 'darwin') return;
  helperFixed = true;
  const helper = path.join(extensionPath, 'node_modules', '@lydell', `node-pty-darwin-${process.arch}`, 'spawn-helper');
  try {
    fs.chmodSync(helper, 0o755);
  } catch {
    /* spawn reports the real error */
  }
}

/**
 * One quadrant shell: a PTY plus a headless terminal that holds the screen, so prompt and bell
 * detection keep working while the view is hidden or moving between windows.
 */
export class Session {
  readonly kind: ShellKind;
  readonly ready: Promise<void>;
  exited = false;
  private readonly proc: pty.IPty;
  private readonly term = new Terminal({ cols: 80, rows: 24, scrollback: 2000, allowProposedApi: true });
  private readonly serializer = new SerializeAddon();
  private disposed = false;

  constructor(private readonly shell: string, readonly cwd: string, extensionPath: string, events: SessionEvents) {
    fixSpawnHelper(extensionPath);
    this.kind = shellKind(shell);
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
    delete env.ELECTRON_RUN_AS_NODE;
    Object.assign(env, { TERM: 'xterm-256color', COLORTERM: 'truecolor', TERM_PROGRAM: 'agent-multi-view' });
    // Otherwise cmd.exe runs a repository's copilot.bat ahead of the installed agent.
    if (this.kind === 'cmd') env.NoDefaultCurrentDirectoryInExePath = '1';
    this.proc = pty.spawn(shell, process.platform === 'darwin' ? ['-l'] : [], {
      name: 'xterm-256color',
      cols: 80,
      rows: 24,
      cwd: fs.existsSync(cwd) ? cwd : os.homedir(),
      env,
    });
    this.term.loadAddon(this.serializer);
    this.term.onBell(() => events.bell());
    // The headless terminal answers device queries; the webview swallows them.
    this.term.onData((d) => this.write(d));
    let markReady: () => void;
    this.ready = new Promise((resolve) => (markReady = resolve));
    const fallback = setTimeout(() => markReady(), 3000);
    let settle: NodeJS.Timeout | undefined;
    this.proc.onData((chunk) => {
      if (this.disposed) return;
      this.term.write(chunk, () => events.data(chunk));
      clearTimeout(settle);
      settle = setTimeout(() => {
        clearTimeout(fallback);
        markReady();
      }, 250);
    });
    this.proc.onExit(({ exitCode }) => {
      this.exited = true;
      markReady();
      if (this.disposed) return;
      const note = `\r\n[process exited with code ${exitCode} - use Restart Quadrant Shell]\r\n`;
      this.term.write(note, () => events.data(note));
    });
  }

  write(data: string): void {
    if (!this.exited && !this.disposed) this.proc.write(data);
  }

  resize(cols: number, rows: number): void {
    if (cols < 2 || rows < 1 || (cols === this.term.cols && rows === this.term.rows)) return;
    this.term.resize(cols, rows);
    if (!this.exited && !this.disposed) this.proc.resize(cols, rows);
  }

  snapshot(): string {
    return this.serializer.serialize();
  }

  clear(): void {
    this.term.clear();
  }

  /** Last `max` non-blank logical lines on the visible screen. */
  recentLines(max: number): string[] {
    const buffer = this.term.buffer.active;
    const lines: string[] = [];
    let tail = '';
    for (let row = buffer.baseY + this.term.rows - 1; row >= buffer.baseY && lines.length < max; row--) {
      const line = buffer.getLine(row);
      if (!line) continue;
      tail = line.translateToString(!tail) + tail;
      if (line.isWrapped) continue;
      if (tail.trim()) lines.unshift(tail.trimEnd());
      tail = '';
    }
    return lines;
  }

  isBusy(): boolean {
    if (this.exited) return false;
    if (process.platform === 'win32') {
      // ConPTY cannot report the foreground process; only a visible shell prompt counts as idle.
      const last = this.recentLines(1)[0] ?? '';
      if (this.kind === 'posix') return !/\$$/.test(last); // Git Bash
      return !/^(PS )?[A-Za-z]:\\[^>]*>\s*$/.test(last);
    }
    const base = (p: string) => path.basename(p).replace(/^-/, '');
    return base(this.proc.process) !== base(this.shell);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (!this.exited) {
      try {
        this.proc.kill();
      } catch {
        /* already gone */
      }
    }
    this.term.dispose();
  }
}
