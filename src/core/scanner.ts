import { Config, isSafePattern } from './config';

const CSI = /\x1b\[[?;\d]*[ -/]*[@-~]/g;
const OSC = /\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g;

export const stripControl = (raw: string): string => raw.replace(CSI, '').replace(OSC, '').replace(/\x07/g, '');

export function matchesApprovalPrompt(attention: Config['attention'], rawLine: string): boolean {
  if (!attention.enabled) return false;
  const clean = stripControl(rawLine).trim();
  if (!clean) return false;
  return attention.approvePatterns.filter(isSafePattern).some((p) => {
    try {
      return new RegExp(p, 'i').test(clean);
    } catch {
      return false;
    }
  });
}

export type ScanOutcome = { kind: 'approval'; prompt: string } | { kind: 'clear' } | { kind: 'unchanged' };

/**
 * Matches only the bottom non-blank line (plus the one before it if the bottom line is a short
 * prompt stub), so prompts that have scrolled up do not re-trigger.
 */
export function evaluateScreen(rawLines: string[], attention: Config['attention'], currentlyWaiting: boolean): ScanOutcome {
  const idle: ScanOutcome = { kind: currentlyWaiting ? 'clear' : 'unchanged' };
  if (!attention.enabled) return idle;
  const lines = rawLines.map((l) => stripControl(l).trim()).filter(Boolean);
  if (!lines.length) return { kind: 'unchanged' };
  const last = lines[lines.length - 1];
  if (matchesApprovalPrompt(attention, last)) return { kind: 'approval', prompt: last.slice(0, 96) };
  if (lines.length >= 2 && last.length <= 12) {
    const prev = lines[lines.length - 2];
    if (matchesApprovalPrompt(attention, prev)) return { kind: 'approval', prompt: `${prev} ${last}`.slice(0, 96) };
  }
  return idle;
}

/** A bell-only alert clears on focus or when non-whitespace output changes (reflow-safe). */
export class BellAlert {
  private baseline: string;

  constructor(lines: string[]) {
    this.baseline = BellAlert.normalize(lines);
  }

  shouldClear(focused: boolean, lines?: string[]): boolean {
    if (focused) return true;
    return lines !== undefined && BellAlert.normalize(lines) !== this.baseline;
  }

  private static normalize(lines: string[]): string {
    return lines.join('').replace(/\s+/g, '');
  }
}
