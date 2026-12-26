export type ShellKind = 'posix' | 'powershell' | 'cmd';

export function shellKind(shellPath: string, platform: NodeJS.Platform = process.platform): ShellKind {
  const name = shellPath.split(/[\\/]/).pop()!.toLowerCase().replace(/\.exe$/, '');
  if (name === 'pwsh' || name === 'powershell') return 'powershell';
  if (name === 'cmd') return 'cmd';
  if (platform === 'win32' && !['bash', 'sh', 'zsh', 'fish'].includes(name)) return 'powershell';
  return 'posix';
}

const SAFE = /^[A-Za-z0-9_@%+=:,./-]+$/;

// PowerShell treats typographic single quotes as string delimiters too.
const powershellQuote = (raw: string) => `'${raw.replace(/['\u2018\u2019\u201a\u201b]/g, '$&$&')}'`;

export function shellQuote(raw: string, kind: ShellKind = 'posix'): string {
  if (raw.length > 0 && !raw.startsWith('-') && SAFE.test(raw) && !(kind === 'cmd' && raw.includes('%'))) return raw;
  if (kind === 'powershell') return powershellQuote(raw);
  if (kind === 'cmd') {
    // Each % is caret-escaped outside the quotes so cmd does not expand %VAR%. Backslashes before a quote are doubled.
    const body = raw.replace(/(\\*)("|%|$)/g, (_, slashes, next) => slashes + slashes + (next === '"' ? '""' : next && '"^%"'));
    return `"${body}"`;
  }
  return `'${raw.replace(/'/g, `'\\''`)}'`;
}

export function commandLine(spec: { command: string; args: string[] }, kind: ShellKind = 'posix'): string {
  const parts: string[] = [];
  if (spec.command.trim()) parts.push(shellQuote(spec.command.trim(), kind));
  for (const a of spec.args) if (a.trim()) parts.push(shellQuote(a, kind));
  const line = parts.join(' ');
  // PowerShell only evaluates a quoted command name when invoked with the call operator.
  return kind === 'powershell' && line.startsWith("'") ? `& ${line}` : line;
}

export function safeCdCommand(targetDir: string, kind: ShellKind = 'posix'): string | undefined {
  if (!targetDir.trim() || /[\x00-\x1f]/.test(targetDir)) return undefined;
  if (kind === 'powershell') return `Set-Location -LiteralPath ${powershellQuote(targetDir)}`;
  if (kind === 'cmd') return targetDir.includes('"') || targetDir.includes('%') ? undefined : `cd /d "${targetDir}"`;
  return `cd -- '${targetDir.replace(/'/g, `'\\''`)}'`;
}
