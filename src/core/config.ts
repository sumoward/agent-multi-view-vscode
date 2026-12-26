import { createHash } from 'crypto';
import { commandLine, ShellKind } from './shell';

export const CONFIG_FILENAME = 'agent-multi-view.json';
export const SCHEMA_FILENAME = 'agent-multi-view.schema.json';
export const CONFIG_DIR = '.vscode';
export const CONFIG_RELATIVE = `${CONFIG_DIR}/${CONFIG_FILENAME}`;

export type WindowMode = 'docked' | 'floating' | 'windowed';
export type Anchor = 'bottom' | 'right' | 'left' | 'top';
export type LayoutMode = 'adaptive' | 'fixed';
export type TwoPaneSplit = 'auto' | 'horizontal' | 'vertical';

export interface ProviderSpec { label: string; command: string; args: string[] }
export interface PaneConfig {
  id: number;
  label: string;
  provider: string;
  cwd: string;
  fontDelta: number;
  autoStart: boolean;
  statusFile: string | null;
}
export interface Config {
  $schema: string;
  version: number;
  window: { mode: WindowMode; anchor: Anchor; zoomedPane: number | null };
  layout: {
    activeCount: number;
    mode: LayoutMode;
    twoPaneSplit: TwoPaneSplit;
    rowRatio: number;
    topColRatio: number;
    botColRatio: number;
    syncCrosshair: boolean;
  };
  font: { family: string | null; globalSize: number; minSize: number; maxSize: number };
  attention: { enabled: boolean; bellTriggersAttention: boolean; approvePatterns: string[] };
  worktree: { branchPrefix: string; siblingDirPattern: string };
  defaults: { provider: string; providers: Record<string, ProviderSpec> };
  panes: PaneConfig[];
}

export const MIN_RATIO = 0.15;
export const MAX_RATIO = 0.85;
export const MAX_PATTERNS = 20;
export const MAX_PATTERN_LENGTH = 120;
const PROVIDER_KEY = /^[a-z0-9][a-z0-9_-]{0,31}$/;

export function defaultProviders(): Record<string, ProviderSpec> {
  return {
    copilot: { label: 'GitHub Copilot', command: 'copilot', args: [] },
    claude: { label: 'Claude', command: 'claude', args: [] },
    pi: { label: 'Pi Agent', command: 'pi', args: [] },
    herdr: { label: 'Pi Swarm / Herdr', command: 'herdr', args: [] },
  };
}

export function defaultApprovePatterns(): string[] {
  return [
    '\\[y/N\\]',
    '\\[Y/n\\]',
    '\\(y/n\\)',
    'Allow\\?\\s*(\\(|$)',
    'Do you want to proceed[^?]*\\?',
    'Proceed\\?\\s*\\[y/N\\]',
    'Approve\\?\\s*\\[y/N\\]',
  ];
}

const own = <T>(o: Record<string, T>, k: string): T | undefined =>
  Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined;

export function isBuiltInUnmodified(key: string, spec: ProviderSpec): boolean {
  const builtin = own(defaultProviders(), key);
  if (!builtin) return false;
  const args = spec.args.filter((a) => a.trim());
  return builtin.command === spec.command.trim() && args.length === 0;
}

/** Reject patterns prone to catastrophic backtracking / ReDoS. */
export function isSafePattern(raw: string): boolean {
  if (!raw.trim() || raw.length > MAX_PATTERN_LENGTH) return false;
  if (/[\x00-\x1f]/.test(raw)) return false;
  return ![
    // Any repeated group: nested or overlapping alternatives backtrack exponentially.
    /\)\s*[+*{]/,
    /\\[1-9]/,
    /\(\?<?[=!]/,
  ].some((r) => r.test(raw));
}

export const cleanLabel = (s: string): string => s.replace(/[\x00-\x1f]/g, '').trim().slice(0, 64);

export function sanitizeBranchPrefix(raw: string): string {
  if (raw.trim().startsWith('-')) return 'agent';
  const cleaned = raw
    .toLowerCase()
    .split('/')
    .map((seg) => seg.replace(/[^a-z0-9._-]+/g, '-').replace(/^[-._]+|[-._]+$/g, ''))
    .filter((seg) => seg && seg !== '..')
    .join('/')
    .slice(0, 48)
    .replace(/^\/+|\/+$/g, '');
  return cleaned || 'agent';
}

export function sanitizeSiblingPattern(raw: string): string {
  let cleaned = raw.trim().replace(/[\\/]/g, '-');
  cleaned = cleaned.replace(/\.\.+/g, '-').replace(/^[-. ]+|[-. ]+$/g, '');
  if (!cleaned) cleaned = '{repo}-q{id}-{slug}';
  return cleaned.slice(0, 96);
}

export function defaultConfig(): Config {
  return normalize({
    $schema: `./${SCHEMA_FILENAME}`,
    version: 1,
    window: { mode: 'docked', anchor: 'bottom', zoomedPane: null },
    layout: {
      activeCount: 4,
      mode: 'adaptive',
      twoPaneSplit: 'auto',
      rowRatio: 0.5,
      topColRatio: 0.5,
      botColRatio: 0.5,
      syncCrosshair: true,
    },
    font: { family: null, globalSize: 12, minSize: 8, maxSize: 24 },
    attention: { enabled: true, bellTriggersAttention: true, approvePatterns: defaultApprovePatterns() },
    worktree: { branchPrefix: 'agent', siblingDirPattern: '{repo}-q{id}-{slug}' },
    defaults: { provider: 'copilot', providers: defaultProviders() },
    panes: [],
  });
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const int = (v: number, lo: number, hi: number) => clamp(Math.trunc(v), lo, hi);
const ratio = (v: number) => Math.round(clamp(v, MIN_RATIO, MAX_RATIO) * 1000) / 1000;
const oneOf = <T extends string>(v: string, valid: readonly T[], fallback: T): T =>
  (valid as readonly string[]).includes(v) ? (v as T) : fallback;

export function normalize(c: Config): Config {
  const providers = defaultProviders();
  for (const [k, v] of Object.entries(c.defaults.providers)) {
    const key = k.trim().toLowerCase();
    if (
      PROVIDER_KEY.test(key) &&
      v.command.trim() &&
      !/[\x00-\x1f]/.test(v.command) &&
      v.args.length <= 32 &&
      v.args.every((a) => a.length <= 512 && !/[\x00-\x1f]/.test(a))
    ) {
      providers[key] = { label: cleanLabel(v.label) || key, command: v.command.trim().slice(0, 256), args: [...v.args] };
    }
  }
  const wantedDefault = c.defaults.provider.trim().toLowerCase();
  const defaultProvider = own(providers, wantedDefault) ? wantedDefault : 'copilot';

  const minSize = int(c.font.minSize, 6, 14);
  const maxSize = Math.max(int(c.font.maxSize, 16, 36), minSize + 2);
  const activeCount = int(c.layout.activeCount, 1, 4);
  const topColRatio = ratio(c.layout.topColRatio);
  const zoomed = c.window.zoomedPane;

  const patterns = [...new Set(c.attention.approvePatterns.filter(isSafePattern))].slice(0, MAX_PATTERNS);

  const byId = new Map(c.panes.map((p) => [p.id, p]));
  const panes: PaneConfig[] = [1, 2, 3, 4].map((id) => {
    const p = byId.get(id);
    const key = p?.provider.trim().toLowerCase();
    return {
      id,
      label: (p && cleanLabel(p.label)) || `idea-${id}`,
      provider: key && own(providers, key) ? key : defaultProvider,
      cwd: p && p.cwd.trim() && !/[\x00-\x1f]/.test(p.cwd) ? p.cwd.slice(0, 1024) : '.',
      fontDelta: int(p?.fontDelta ?? 0, -6, 10),
      autoStart: p?.autoStart ?? false,
      statusFile: p?.statusFile && p.statusFile.trim() && !/[\x00-\x1f]/.test(p.statusFile) ? p.statusFile.slice(0, 1024) : null,
    };
  });

  return {
    $schema: c.$schema.trim() || `./${SCHEMA_FILENAME}`,
    version: 1,
    window: {
      mode: oneOf(c.window.mode, ['docked', 'floating', 'windowed'], 'docked'),
      anchor: oneOf(c.window.anchor, ['bottom', 'right', 'left', 'top'], 'bottom'),
      zoomedPane: zoomed !== null && Number.isInteger(zoomed) && zoomed >= 1 && zoomed <= activeCount ? zoomed : null,
    },
    layout: {
      activeCount,
      mode: c.layout.mode === 'fixed' ? 'fixed' : 'adaptive',
      twoPaneSplit: oneOf(c.layout.twoPaneSplit, ['auto', 'horizontal', 'vertical'], 'auto'),
      rowRatio: ratio(c.layout.rowRatio),
      topColRatio,
      botColRatio: c.layout.syncCrosshair ? topColRatio : ratio(c.layout.botColRatio),
      syncCrosshair: c.layout.syncCrosshair,
    },
    font: {
      family: (c.font.family && cleanLabel(c.font.family)) || null,
      globalSize: int(c.font.globalSize, minSize, maxSize),
      minSize,
      maxSize,
    },
    attention: {
      enabled: c.attention.enabled,
      bellTriggersAttention: c.attention.bellTriggersAttention,
      approvePatterns: patterns.length ? patterns : defaultApprovePatterns(),
    },
    worktree: {
      branchPrefix: sanitizeBranchPrefix(c.worktree.branchPrefix),
      siblingDirPattern: sanitizeSiblingPattern(c.worktree.siblingDirPattern),
    },
    defaults: { provider: defaultProvider, providers },
    panes,
  };
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const obj = (o: Obj, k: string): Obj | undefined => (isObj(o[k]) ? (o[k] as Obj) : undefined);
const arr = (o: Obj, k: string): unknown[] | undefined => (Array.isArray(o[k]) ? (o[k] as unknown[]) : undefined);
const str = (o: Obj, k: string): string | undefined => (typeof o[k] === 'string' ? (o[k] as string) : undefined);
const num = (o: Obj, k: string): number | undefined =>
  typeof o[k] === 'number' && Number.isFinite(o[k]) ? (o[k] as number) : undefined;
const bool = (o: Obj, k: string): boolean | undefined => (typeof o[k] === 'boolean' ? (o[k] as boolean) : undefined);
const strings = (a: unknown[] | undefined): string[] | undefined => a?.filter((x): x is string => typeof x === 'string');

/**
 * Field-level overlay of `raw` onto `base`, so partial edits keep omitted values.
 * Returns undefined for blank, truncated or non-object JSON so a mid-save file never resets the layout.
 */
export function tryParseConfig(raw: string, base: Config = defaultConfig()): Config | undefined {
  if (!raw.trim()) return undefined;
  let root: unknown;
  try {
    root = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!isObj(root)) return undefined;

  const w = obj(root, 'window') ?? {};
  const l = obj(root, 'layout') ?? {};
  const f = obj(root, 'font') ?? {};
  const a = obj(root, 'attention') ?? {};
  const wt = obj(root, 'worktree') ?? {};
  const d = obj(root, 'defaults') ?? {};

  const providers: Record<string, ProviderSpec> = { ...base.defaults.providers };
  for (const [k, v] of Object.entries(obj(d, 'providers') ?? {})) {
    if (!isObj(v)) continue;
    const existing = own(providers, k.trim().toLowerCase());
    providers[k] = {
      label: str(v, 'label') ?? existing?.label ?? k,
      command: str(v, 'command') ?? existing?.command ?? '',
      args: strings(arr(v, 'args')) ?? existing?.args ?? [],
    };
  }
  const defaults = { provider: str(d, 'provider') ?? base.defaults.provider, providers };

  const basePanes = new Map(base.panes.map((p) => [p.id, p]));
  const panes = arr(root, 'panes')?.flatMap((p): PaneConfig[] => {
    if (!isObj(p)) return [];
    const id = num(p, 'id');
    if (id === undefined) return [];
    const prev = basePanes.get(id);
    return [
      {
        id,
        label: str(p, 'label') ?? prev?.label ?? `idea-${id}`,
        provider: str(p, 'provider') ?? defaults.provider,
        cwd: str(p, 'cwd') ?? prev?.cwd ?? '.',
        fontDelta: num(p, 'fontDelta') ?? prev?.fontDelta ?? 0,
        autoStart: bool(p, 'autoStart') ?? prev?.autoStart ?? false,
        statusFile: 'statusFile' in p ? (str(p, 'statusFile') ?? null) : (prev?.statusFile ?? null),
      },
    ];
  });

  return normalize({
    $schema: str(root, '$schema') ?? base.$schema,
    version: 1,
    window: {
      mode: (str(w, 'mode') ?? base.window.mode) as WindowMode,
      anchor: (str(w, 'anchor') ?? base.window.anchor) as Anchor,
      zoomedPane: 'zoomedPane' in w ? (num(w, 'zoomedPane') ?? null) : base.window.zoomedPane,
    },
    layout: {
      activeCount: num(l, 'activeCount') ?? base.layout.activeCount,
      mode: (str(l, 'mode') ?? base.layout.mode) as LayoutMode,
      twoPaneSplit: (str(l, 'twoPaneSplit') ?? base.layout.twoPaneSplit) as TwoPaneSplit,
      rowRatio: num(l, 'rowRatio') ?? base.layout.rowRatio,
      topColRatio: num(l, 'topColRatio') ?? base.layout.topColRatio,
      botColRatio: num(l, 'botColRatio') ?? base.layout.botColRatio,
      syncCrosshair: bool(l, 'syncCrosshair') ?? base.layout.syncCrosshair,
    },
    font: {
      family: 'family' in f ? (str(f, 'family') ?? null) : base.font.family,
      globalSize: num(f, 'globalSize') ?? base.font.globalSize,
      minSize: num(f, 'minSize') ?? base.font.minSize,
      maxSize: num(f, 'maxSize') ?? base.font.maxSize,
    },
    attention: {
      enabled: bool(a, 'enabled') ?? base.attention.enabled,
      bellTriggersAttention: bool(a, 'bellTriggersAttention') ?? base.attention.bellTriggersAttention,
      approvePatterns: strings(arr(a, 'approvePatterns')) ?? base.attention.approvePatterns,
    },
    worktree: {
      branchPrefix: str(wt, 'branchPrefix') ?? base.worktree.branchPrefix,
      siblingDirPattern: str(wt, 'siblingDirPattern') ?? base.worktree.siblingDirPattern,
    },
    defaults,
    panes: panes ?? base.panes,
  });
}

export const toJson = (c: Config): string => JSON.stringify(c, null, 2) + '\n';

export const paneOf = (c: Config, paneId: number): PaneConfig => c.panes[paneId - 1];

export function providerFor(c: Config, paneId: number): ProviderSpec {
  return (
    own(c.defaults.providers, paneOf(c, paneId)?.provider ?? c.defaults.provider) ??
    own(c.defaults.providers, c.defaults.provider) ??
    defaultProviders().copilot
  );
}

export function effectiveFontSize(c: Config, paneId: number): number {
  return clamp(c.font.globalSize + (paneOf(c, paneId)?.fontDelta ?? 0), c.font.minSize, c.font.maxSize);
}

export function withPane(c: Config, paneId: number, patch: Partial<PaneConfig>): Config {
  return normalize({ ...c, panes: c.panes.map((p) => (p.id === paneId ? { ...p, ...patch } : p)) });
}

const customProviders = (c: Config) =>
  Object.entries(c.defaults.providers)
    .filter(([key, spec]) => !isBuiltInUnmodified(key, spec))
    .sort(([a], [b]) => (a < b ? -1 : 1));

/** SHA-256 of everything repo-supplied config could execute: auto-start panes and custom or overridden providers. */
export function executionFingerprint(c: Config): string {
  const custom = customProviders(c);
  const auto = c.panes.filter((p) => p.autoStart);
  if (!custom.length && !auto.length) return '';
  const material = [
    ...auto.map((p) => {
      const spec = providerFor(c, p.id);
      return JSON.stringify(['AUTO', p.id, p.provider, spec.command, spec.args, p.cwd]);
    }),
    ...custom.map(([key, spec]) => JSON.stringify(['PROV', key, spec.command, spec.args])),
    ...(custom.length ? c.panes.map((p) => JSON.stringify(['CWD', p.id, p.cwd])) : []),
  ].join('\n');
  return createHash('sha256').update(material).digest('hex');
}

export function paneRequiresTrust(c: Config, paneId: number): boolean {
  const pane = paneOf(c, paneId);
  if (!pane) return false;
  return pane.autoStart || !isBuiltInUnmodified(pane.provider, providerFor(c, paneId));
}

export function trustSummaryLines(c: Config, kind: ShellKind = 'posix'): string[] {
  return [
    ...c.panes
      .filter((p) => p.autoStart)
      .map((p) => `Auto-start Q${p.id} (${p.label}): ${commandLine(providerFor(c, p.id), kind)}  [cwd=${p.cwd}]`),
    ...customProviders(c).map(
      ([key, spec]) => `Custom provider '${key}' (${spec.label}): ${commandLine(spec, kind)}`,
    ),
  ];
}

export function shortProviderName(key: string, spec: ProviderSpec): string {
  const names: Record<string, string> = { copilot: 'Copilot', claude: 'Claude', pi: 'Pi Agent', herdr: 'Herdr' };
  const base = own(names, key) ?? spec.label;
  return own(defaultProviders(), key) && !isBuiltInUnmodified(key, spec) ? `${base}*` : base;
}
