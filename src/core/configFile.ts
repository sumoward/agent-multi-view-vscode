import * as fs from 'fs';
import * as path from 'path';
import { Config, toJson, tryParseConfig } from './config';
import { isWithin } from './status';

export function writeAtomically(target: string, data: string | Buffer): void {
  const tmp = path.join(path.dirname(target), `.${path.basename(target)}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`);
  try {
    fs.writeFileSync(tmp, data, { flag: 'wx' });
    fs.renameSync(tmp, target);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

/** Refuses a directory that a symlink redirects outside the workspace. */
export function assertInside(root: string, dir: string): void {
  if (!fs.lstatSync(dir, { throwIfNoEntry: false })) return;
  if (!isWithin(fs.realpathSync.native(root), fs.realpathSync.native(dir))) {
    throw new Error(`${dir} points outside the workspace; not writing to it`);
  }
}

/** Tracks the last JSON seen on disk so a pending save never clobbers an external edit. */
export class ConfigFile {
  private lastObserved: string | undefined;

  constructor(readonly path: string, private readonly root?: string) {}

  private read(): string | undefined {
    try {
      return fs.readFileSync(this.path, 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw e;
    }
  }

  /** New config if the file changed and parses; partial files overlay the defaults. */
  reload(): Config | undefined {
    const raw = this.read();
    if (raw === this.lastObserved) return undefined;
    if (raw === undefined) {
      this.lastObserved = undefined;
      return undefined;
    }
    const parsed = tryParseConfig(raw);
    if (parsed) this.lastObserved = raw;
    return parsed;
  }

  writeIfUnchanged(config: Config): boolean {
    const raw = this.read();
    if (raw !== undefined && raw !== this.lastObserved) return false;
    const json = toJson(config);
    if (this.root) assertInside(this.root, path.dirname(this.path));
    fs.mkdirSync(path.dirname(this.path), { recursive: true });
    writeAtomically(this.path, json);
    this.lastObserved = json;
    return true;
  }
}
