import { execFile } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { Config, sanitizeBranchPrefix, sanitizeSiblingPattern } from './config';

interface GitResult { code: number; stdout: string; stderr: string }

function git(dir: string, timeout: number, ...args: string[]): Promise<GitResult | undefined> {
  return new Promise((resolve) => {
    execFile('git', ['-C', dir, ...args], { timeout, maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      if (err && typeof err.code !== 'number') return resolve(undefined);
      resolve({ code: err ? (err.code as number) : 0, stdout, stderr });
    });
  });
}

const isDir = (p: string) => {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
};

export async function currentBranch(dir: string): Promise<string | undefined> {
  if (!isDir(dir)) return undefined;
  const res = await git(dir, 3000, 'rev-parse', '--abbrev-ref', 'HEAD');
  return res?.code === 0 ? res.stdout.trim() || undefined : undefined;
}

export async function unifiedDiff(dir: string): Promise<string> {
  if (!isDir(dir)) return '';
  let tracked = await git(dir, 5000, 'diff', '--no-ext-diff', 'HEAD');
  if (tracked?.code !== 0) {
    // No commit yet: staged and unstaged patches are separate.
    const staged = await git(dir, 5000, 'diff', '--no-ext-diff', '--cached');
    tracked = await git(dir, 5000, 'diff', '--no-ext-diff');
    if (tracked && staged?.code === 0) tracked.stdout = staged.stdout + tracked.stdout;
  }
  const status = await git(dir, 3000, 'status', '--short');
  let out = '';
  const summary = status?.code === 0 ? status.stdout.trimEnd() : '';
  if (summary) out += `# Working tree status (${dir})\n${summary.split('\n').map((l) => `#   ${l}`).join('\n')}\n\n`;
  const patch = tracked?.code === 0 ? tracked.stdout : '';
  return out + (patch.trim() ? patch : '# No tracked changes yet.\n');
}

export const slugify = (raw: string): string =>
  raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 28);

export function isValidBranchName(branch: string): boolean {
  return (
    !!branch.trim() &&
    !branch.startsWith('-') &&
    !branch.startsWith('/') &&
    !branch.endsWith('/') &&
    !branch.endsWith('.lock') &&
    !branch.includes('..') &&
    !branch.includes('//') &&
    !/[\x00-\x20~^:?*[\\]/.test(branch)
  );
}

const realpath = (p: string) => {
  try {
    // native expands Windows 8.3 short names, which git reports in long form.
    return fs.realpathSync.native(p);
  } catch {
    return undefined;
  }
};

async function isRegisteredWorktree(repo: string, target: string, branch: string): Promise<boolean> {
  const listing = await git(repo, 3000, 'worktree', 'list', '--porcelain');
  const wanted = realpath(target);
  if (listing?.code !== 0 || !wanted) return false;
  let match = false;
  for (const line of listing.stdout.split(/\r?\n/)) {
    if (!line) match = false;
    else if (line.startsWith('worktree ')) match = realpath(line.slice('worktree '.length)) === wanted;
    else if (match && line === `branch refs/heads/${branch}`) return true;
  }
  return false;
}

/** Creates (or reattaches) a sibling worktree `{repo}-q{id}-{slug}` on branch `agent/q{id}-{slug}`. */
export async function createIsolatedWorktree(
  repoDir: string,
  paneId: number,
  label: string,
  config: Config['worktree'],
): Promise<{ dir: string; branch: string }> {
  if (!isDir(repoDir)) throw new Error(`Repository directory does not exist: ${repoDir}`);
  const repo = path.resolve(repoDir);
  const repoName = slugify(path.basename(repo)) || 'repo';
  const slug = slugify(label) || `idea-${paneId}`;
  const branch = `${sanitizeBranchPrefix(config.branchPrefix)}/q${paneId}-${slug}`;
  if (!isValidBranchName(branch)) throw new Error(`Invalid branch name: ${branch}`);

  const dirName = sanitizeSiblingPattern(config.siblingDirPattern)
    .replaceAll('{repo}', repoName)
    .replaceAll('{id}', String(paneId))
    .replaceAll('{slug}', slug)
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '');
  if (!dirName) throw new Error('Invalid worktree directory pattern');

  const parent = path.dirname(repo);
  const target = path.resolve(parent, dirName);
  if (path.dirname(target) !== parent || target === repo) {
    throw new Error(`Worktree path escapes sibling directory: ${target}`);
  }

  if (fs.existsSync(target) || isSymlink(target)) {
    if (!isSymlink(target) && isDir(target) && (await isRegisteredWorktree(repo, target, branch))) {
      return { dir: target, branch };
    }
    throw new Error(`Path exists but is not a registered worktree for ${branch}: ${target}`);
  }

  const exists = (await git(repo, 3000, 'show-ref', '--verify', '--quiet', `refs/heads/${branch}`))?.code === 0;
  const add = exists
    ? await git(repo, 15000, 'worktree', 'add', '--', target, branch)
    : await git(repo, 15000, 'worktree', 'add', '-b', branch, '--', target);
  if (!add) throw new Error('Timed out running git worktree add');
  if (add.code !== 0) throw new Error((add.stderr.trim() || add.stdout.trim()) || 'git worktree add failed');
  return { dir: target, branch };
}

function isSymlink(p: string): boolean {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}
