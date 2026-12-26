import { FitAddon } from '@xterm/addon-fit';
import { ITheme, Terminal } from '@xterm/xterm';
import type { FromWebview, GlobalCommand, PaneCommand, PaneView, ToWebview, ViewState } from '../core/protocol';
import { terminalShortcut } from '../core/shortcuts';

declare function acquireVsCodeApi(): { postMessage(m: FromWebview): void };
const api = acquireVsCodeApi();
const post = (m: FromWebview) => api.postMessage(m);

const MIN_RATIO = 0.15;
const MAX_RATIO = 0.85;
const isMac = navigator.platform.startsWith('Mac');
const isLinux = navigator.platform.startsWith('Linux');

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text) node.textContent = text;
  return node;
}

function button(text: string, title: string, onClick: () => void, className = ''): HTMLButtonElement {
  const b = el('button', className, text);
  b.type = 'button';
  b.title = title;
  b.addEventListener('mousedown', (e) => e.preventDefault());
  b.addEventListener('click', (e) => {
    e.stopPropagation();
    onClick();
  });
  return b;
}

function theme(): ITheme {
  const css = getComputedStyle(document.body);
  const v = (name: string) => css.getPropertyValue(`--term-${name}`).trim();
  const names = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'];
  const result: Record<string, string> = {
    background: v('background'),
    foreground: v('foreground'),
    cursor: v('cursor'),
    cursorAccent: v('background'),
    selectionBackground: v('selection'),
  };
  for (const name of names) {
    result[name] = v(name);
    result[`bright${name[0].toUpperCase()}${name.slice(1)}`] = v(`bright-${name}`);
  }
  return result as ITheme;
}

class Pane {
  readonly root = el('section', 'pane');
  private readonly badge: HTMLSpanElement;
  private readonly title = el('span', 'title');
  private readonly provider: HTMLButtonElement;
  private readonly zoom: HTMLButtonElement;
  private readonly host = el('div', 'terminal');
  private readonly approval = el('div', 'approval');
  private readonly prompt = el('span', 'prompt');
  private readonly approve: HTMLButtonElement;
  private readonly deny: HTMLButtonElement;
  private readonly footerLeft = el('span', 'footer-left');
  private readonly footerRight = el('span', 'footer-right');
  private readonly term = new Terminal({ cursorBlink: true, scrollback: 2000, theme: theme(), allowProposedApi: true });
  private readonly fit = new FitAddon();
  private opened = false;
  private size = { cols: 0, rows: 0 };

  constructor(readonly id: number) {
    this.root.dataset.pane = String(id);
    const cmd = (command: PaneCommand) => () => post({ type: 'pane', id, command });

    const header = el('header');
    this.badge = el('span', 'badge', `Q${id}`);
    this.title.title = 'Double-click to rename idea label';
    this.title.addEventListener('dblclick', (e) => {
      e.stopPropagation();
      cmd('rename')();
    });
    this.provider = button('', '', cmd('menu'), 'provider');
    this.zoom = button('⤢', `Zoom / Restore Q${id} (Alt+Z)`, cmd('zoom'));
    const tools = el('div', 'tools');
    tools.append(
      this.provider,
      button('▶', `Launch selected agent command in Q${id}`, cmd('launch'), 'launch'),
      button('⎇', `Isolate Q${id} into its own sibling Git worktree`, cmd('worktree'), 'secondary'),
      button('±', `Open diff glance for Q${id} working directory`, cmd('diff'), 'secondary'),
      button('A−', `Decrease font size in Q${id}`, cmd('fontDown'), 'secondary'),
      button('A+', `Increase font size in Q${id}`, cmd('fontUp'), 'secondary'),
      this.zoom,
    );
    header.append(this.badge, el('span', 'dot', '●'), this.title, tools);
    header.addEventListener('dblclick', cmd('zoom'));

    this.approve = button('', 'Approve waiting prompt or review trust (Alt+Y)', cmd('approve'), 'approve');
    this.deny = button('', 'Deny waiting prompt or dismiss blocked auto-start', cmd('deny'), 'deny');
    this.approval.append(this.prompt, this.approve, this.deny);
    this.approval.hidden = true;

    const footer = el('footer');
    footer.append(this.footerLeft, this.footerRight);
    this.root.append(header, this.host, this.approval, footer);
    this.root.addEventListener('mousedown', () => {
      post({ type: 'focus', id });
      this.term.focus();
    });

    this.term.loadAddon(this.fit);
    this.term.onData((data) => post({ type: 'input', id, data }));
    // The extension host's headless terminal is the one that answers device queries.
    for (const query of [{ final: 'c' }, { prefix: '>', final: 'c' }, { final: 'n' }, { prefix: '?', final: 'n' }]) {
      this.term.parser.registerCsiHandler(query, () => true);
    }
    this.term.attachCustomKeyEventHandler((e) => this.handleKey(e));
    new ResizeObserver(() => this.refit()).observe(this.host);
  }

  /** Returns false for keys xterm must not handle. */
  private handleKey(e: KeyboardEvent): boolean {
    const shortcut = terminalShortcut(e);
    if (shortcut) {
      e.preventDefault();
      e.stopPropagation();
      if (e.type === 'keydown') post(shortcut);
      return false;
    }
    const mod = isMac ? e.metaKey : e.ctrlKey;
    if (mod && e.code === 'KeyC' && this.term.hasSelection()) {
      if (e.type === 'keydown') void navigator.clipboard.writeText(this.term.getSelection());
      return false;
    }
    if (mod && e.code === 'KeyV' && (!isLinux || e.shiftKey)) return false;
    return true;
  }

  private open(): void {
    if (this.opened || !this.host.isConnected || !this.host.clientWidth) return;
    this.opened = true;
    this.term.open(this.host);
    this.term.textarea?.addEventListener('focus', () => post({ type: 'focus', id: this.id }));
  }

  refit(): void {
    if (!this.host.isConnected || !this.host.clientWidth || !this.host.clientHeight) return;
    this.open();
    this.fit.fit();
    const { cols, rows } = this.term;
    if (cols !== this.size.cols || rows !== this.size.rows) {
      this.size = { cols, rows };
      post({ type: 'resize', id: this.id, cols, rows });
    }
  }

  update(view: PaneView, state: ViewState): void {
    const focused = state.focused === this.id;
    this.root.classList.toggle('focused', focused);
    this.root.classList.toggle('waiting', !!view.attention);
    this.title.textContent = view.label;
    this.provider.textContent = `${view.provider} ▾`;
    this.provider.title = view.providerTooltip;
    this.zoom.classList.toggle('active', state.zoomed === this.id);
    this.footerLeft.textContent = view.footerLeft;
    this.footerLeft.title = view.footerLeft;
    this.footerRight.textContent = view.footerRight;
    this.approval.hidden = !view.attention;
    if (view.attention) {
      this.prompt.textContent = `⚠ ${view.attention.prompt}`;
      this.prompt.title = view.attention.prompt;
      this.approve.hidden = !view.attention.approve;
      this.deny.hidden = !view.attention.deny;
      this.approve.textContent = view.attention.approve ?? '';
      this.deny.textContent = view.attention.deny ?? '';
    }
    if (this.term.options.fontSize !== view.fontSize || this.term.options.fontFamily !== state.fontFamily) {
      this.term.options.fontSize = view.fontSize;
      this.term.options.fontFamily = state.fontFamily;
      this.size = { cols: 0, rows: 0 };
      this.refit();
    }
  }

  reset(data: string): void {
    this.term.reset();
    this.term.write(data);
    this.size = { cols: 0, rows: 0 };
    this.refit();
  }

  write(data: string): void {
    this.term.write(data);
  }

  clear(): void {
    this.term.clear();
  }

  focus(): void {
    this.refit();
    this.term.focus();
  }

  retheme(): void {
    this.term.options.theme = theme();
  }
}

const app = document.getElementById('app')!;
const toolbar = el('nav', 'toolbar');
const grid = el('main', 'grid');
const strip = el('div', 'strip');
const stripLeft = el('span', 'strip-summary');
const stripRight = el('span', 'strip-ratio');
strip.append(stripLeft, stripRight);
app.append(toolbar, grid, strip);

const global = (command: GlobalCommand) => () => post({ type: 'global', command });
const counts = [1, 2, 3, 4].map((n) => button(String(n), `Show ${n} active agent quadrant(s)`, () => post({ type: 'count', count: n }), 'count'));
const modeButton = button('Adaptive', 'Toggle Adaptive layout vs Fixed 2x2 grid', global('mode'));
const waitingButton = button('', 'Jump to next quadrant awaiting approval (Alt+N)', global('jump'), 'waiting-jump');
const fontReadout = el('span', 'readout', '12px');
const zoomButton = button('Zoom', 'Zoom / Restore focused quadrant (Alt+Z)', global('zoom'));
const detachButton = button('Detach', 'Detach to a separate window or dock back into the panel', global('detach'));
const left = el('div', 'group');
left.append(el('span', 'masthead', 'Ideas'), ...counts, modeButton, waitingButton);
const right = el('div', 'group right');
right.append(
  button('Broadcast', 'Broadcast a prompt or command to all active quadrants (Alt+B)', global('broadcast')),
  el('span', 'muted', 'Font'),
  button('−', 'Decrease global font size across all quadrants', global('fontDown')),
  fontReadout,
  button('+', 'Increase global font size across all quadrants', global('fontUp')),
  button('50/50', 'Reset relative horizontal and vertical proportions to 50/50', global('reset')),
  zoomButton,
  detachButton,
  button('JSON', 'Open agent-multi-view.json (live-reloaded agent config)', global('json')),
  button('⚙', 'Agent Multi-View settings', global('settings')),
);
toolbar.append(left, right);

const panes = new Map<number, Pane>([1, 2, 3, 4].map((id) => [id, new Pane(id)]));
const placeholders = new Map(
  [1, 2, 3, 4].map((id) => {
    const card = el('section', 'pane placeholder');
    card.dataset.pane = String(id);
    const hint = el('span', 'muted');
    card.append(button(`+ Activate Q${id}`, `Activate quadrant ${id}`, () => post({ type: 'pane', id, command: 'activate' }), 'primary'), hint);
    return [id, { card, hint }];
  }),
);

let state: ViewState | undefined;
let structure = '';
let ratios = { row: 0.5, top: 0.5, bot: 0.5 };
let dragging = false;

type Axis = 'row' | 'top' | 'bot';

function setRatio(split: HTMLElement, ratio: number): void {
  (split.children[0] as HTMLElement).style.flexGrow = String(ratio);
  (split.children[2] as HTMLElement).style.flexGrow = String(1 - ratio);
}

function applyRatios(): void {
  for (const split of grid.querySelectorAll<HTMLElement>('.split')) setRatio(split, ratios[split.dataset.axis as Axis]);
}

function split(axis: Axis, vertical: boolean, first: HTMLElement, second: HTMLElement): HTMLElement {
  const box = el('div', `split ${vertical ? 'vertical' : 'horizontal'}`);
  box.dataset.axis = axis;
  const divider = el('div', 'divider');
  divider.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    divider.setPointerCapture(e.pointerId);
    dragging = true;
    const move = (ev: PointerEvent) => {
      const rect = box.getBoundingClientRect();
      const raw = vertical ? (ev.clientY - rect.top) / rect.height : (ev.clientX - rect.left) / rect.width;
      const value = Math.min(MAX_RATIO, Math.max(MIN_RATIO, raw));
      ratios[axis] = value;
      if (axis !== 'row' && state?.syncCrosshair) ratios.top = ratios.bot = value;
      applyRatios();
    };
    const up = () => {
      dragging = false;
      divider.removeEventListener('pointermove', move);
      divider.removeEventListener('pointerup', up);
      // A lone 2-pane column split uses the top ratio, so it stays authoritative when synced.
      post({ type: 'ratios', rowRatio: ratios.row, topColRatio: ratios.top, botColRatio: ratios.bot });
    };
    divider.addEventListener('pointermove', move);
    divider.addEventListener('pointerup', up);
  });
  box.append(first, divider, second);
  return box;
}

function stacked(s: ViewState): boolean {
  if (s.twoPaneSplit !== 'auto') return s.twoPaneSplit === 'vertical';
  if (s.docked && (s.anchor === 'left' || s.anchor === 'right')) return true;
  return grid.clientHeight > grid.clientWidth;
}

function layout(s: ViewState): void {
  const vertical = stacked(s);
  const key = JSON.stringify([s.activeCount, s.mode, s.zoomed, s.activeCount === 2 && vertical]);
  if (key === structure) return;
  structure = key;
  const slot = (id: number) => (id <= s.activeCount ? panes.get(id)!.root : placeholders.get(id)!.card);
  let content: HTMLElement;
  if (s.zoomed !== null) content = panes.get(s.zoomed)!.root;
  else if (s.mode === 'fixed' || s.activeCount === 4) {
    content = split('row', true, split('top', false, slot(1), slot(2)), split('bot', false, slot(3), slot(4)));
  } else if (s.activeCount === 1) content = slot(1);
  else if (s.activeCount === 2) content = split(vertical ? 'row' : 'top', vertical, slot(1), slot(2));
  else content = split('row', true, slot(1), split('bot', false, slot(2), slot(3)));
  for (const pane of panes.values()) pane.root.style.flexGrow = '';
  for (const { card } of placeholders.values()) card.style.flexGrow = '';
  grid.replaceChildren(content);
}

function render(s: ViewState): void {
  state = s;
  counts.forEach((b, i) => b.classList.toggle('active', i + 1 === s.activeCount));
  modeButton.textContent = s.mode === 'fixed' ? '2×2' : 'Adaptive';
  waitingButton.hidden = s.waiting === 0;
  waitingButton.textContent = `⚠ ${s.waiting} awaiting (Alt+N)`;
  fontReadout.textContent = `${s.globalSize}px`;
  zoomButton.textContent = s.zoomed !== null ? 'Restore' : 'Zoom';
  detachButton.textContent = s.docked ? 'Detach' : 'Dock';
  stripLeft.textContent = s.strip;
  stripRight.textContent = s.ratioText;
  if (!dragging) ratios = { row: s.rowRatio, top: s.topColRatio, bot: s.botColRatio };
  layout(s);
  applyRatios();
  for (const view of s.panes) {
    panes.get(view.id)!.update(view, s);
    placeholders.get(view.id)!.hint.textContent = view.hint;
  }
  for (const pane of panes.values()) pane.refit();
}

window.addEventListener('message', (e: MessageEvent<ToWebview>) => {
  const m = e.data;
  if (m.type === 'state') render(m.state);
  else if (m.type === 'reset') panes.get(m.id)!.reset(m.data);
  else if (m.type === 'data') panes.get(m.id)!.write(m.data);
  else if (m.type === 'clear') panes.get(m.id)!.clear();
  else if (m.type === 'focus') {
    if (document.hasFocus()) panes.get(m.id)!.focus();
    else {
      window.focus();
      setTimeout(() => panes.get(m.id)!.focus(), 0);
    }
  }
});
window.addEventListener('focus', () => post({ type: 'viewFocus', focused: true }));
window.addEventListener('blur', () => post({ type: 'viewFocus', focused: false }));
new ResizeObserver(() => state && render(state)).observe(grid);
new MutationObserver(() => panes.forEach((p) => p.retheme())).observe(document.body, { attributes: true, attributeFilter: ['class'] });

post({ type: 'ready' });
post({ type: 'viewFocus', focused: document.hasFocus() });
