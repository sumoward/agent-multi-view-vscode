import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { CONFIG_DIR } from './config';

export type PiState = 'running' | 'waiting_approval' | 'done' | 'failed';
export interface PiStatus {
  state: PiState;
  prompt?: string;
  updatedAt?: string;
  costUsd?: number;
  tokens?: number;
  label?: string;
}

const MAX_BYTES = 8192;
const MAX_AGE_MS = 10 * 60 * 1000;
const STATES: PiState[] = ['running', 'waiting_approval', 'done', 'failed'];
const ISO_UTC = /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:?\d\d)$/;

export const defaultStatusFile = (paneId: number) => `${CONFIG_DIR}/agent-multi-view-status-q${paneId}.json`;

export function isFresh(status: PiStatus, now = Date.now()): boolean {
  if (!status.updatedAt || !ISO_UTC.test(status.updatedAt)) return false;
  const t = Date.parse(status.updatedAt);
  return t <= now && now - t <= MAX_AGE_MS;
}

export function footerSuffix(s: PiStatus): string {
  const parts: string[] = [s.state];
  if (s.costUsd !== undefined) parts.push(`$${s.costUsd.toFixed(4)}`);
  if (s.tokens !== undefined) parts.push(`${s.tokens}tok`);
  return parts.join(' · ');
}

export function parseStatus(raw: string): PiStatus | undefined {
  if (!raw.trim() || raw.length > MAX_BYTES) return undefined;
  let p: Record<string, unknown>;
  try {
    p = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (typeof p !== 'object' || p === null || Array.isArray(p)) return undefined;
  const text = (v: unknown, n: number) => (typeof v === 'string' ? v.replace(/[\x00-\x1f]/g, '').slice(0, n) : undefined);
  const positive = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);
  const state = typeof p.state === 'string' ? (p.state.toLowerCase() as PiState) : 'running';
  return {
    state: STATES.includes(state) ? state : 'running',
    prompt: text(p.prompt, 160),
    updatedAt: typeof p.updatedAt === 'string' ? p.updatedAt : undefined,
    costUsd: positive(p.costUsd),
    tokens: positive(p.tokens),
    label: text(p.label, 64),
  };
}

export const isWithin = (root: string, candidate: string) => {
  const rel = path.relative(root, candidate);
  return rel === '' || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel));
};

const piCache = (home: string) => path.resolve(home, '.cache', 'pi-agent');

/** Confines a repo-configured statusFile to the project root or ~/.cache/pi-agent/. */
export function resolveSafeStatusPath(
  projectRoot: string,
  configured: string | null,
  paneId: number,
  home = os.homedir(),
): string | undefined {
  if (!projectRoot) return undefined;
  const root = path.resolve(projectRoot);
  const candidate = path.resolve(root, configured?.trim() ? configured : defaultStatusFile(paneId));
  if (isWithin(root, candidate)) return candidate;
  if (home && isWithin(piCache(home), candidate)) return candidate;
  return undefined;
}

export function readFreshStatus(
  projectRoot: string,
  configured: string | null,
  paneId: number,
  home = os.homedir(),
  now = Date.now(),
): PiStatus | undefined {
  const candidate = resolveSafeStatusPath(projectRoot, configured, paneId, home);
  if (!candidate) return undefined;
  try {
    const root = path.resolve(projectRoot);
    const allowed = isWithin(root, candidate) ? root : piCache(home);
    const real = fs.realpathSync(candidate);
    if (!isWithin(fs.realpathSync(allowed), real) || !fs.statSync(real).isFile()) return undefined;
    const fd = fs.openSync(real, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    try {
      const buf = Buffer.alloc(MAX_BYTES + 1);
      let n = 0;
      let read: number;
      while (n < buf.length && (read = fs.readSync(fd, buf, n, buf.length - n, null)) > 0) n += read;
      if (n > MAX_BYTES) return undefined;
      const status = parseStatus(buf.toString('utf8', 0, n));
      return status && isFresh(status, now) ? status : undefined;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return undefined;
  }
}
