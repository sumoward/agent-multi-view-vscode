import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { Config, CONFIG_DIR, CONFIG_FILENAME, defaultConfig, normalize, SCHEMA_FILENAME, toJson } from '../core/config';
import { assertInside, ConfigFile, writeAtomically } from '../core/configFile';

/** Owns `.vscode/agent-multi-view.json`: debounced atomic writes and live hot-reload. */
export class ConfigService implements vscode.Disposable {
  private config = defaultConfig();
  private file: ConfigFile | undefined;
  private watcher: vscode.FileSystemWatcher | undefined;
  private pendingWrite: NodeJS.Timeout | undefined;
  private pendingReload: NodeJS.Timeout | undefined;
  private readonly emitter = new vscode.EventEmitter<Config>();
  readonly onChange = this.emitter.event;

  constructor(private readonly root: string | undefined, private readonly schemaSource: string, private readonly log: vscode.OutputChannel) {
    if (!root) return;
    this.file = new ConfigFile(path.join(root, CONFIG_DIR, CONFIG_FILENAME), root);
    try {
      this.writeSchema();
    } catch (e) {
      log.appendLine(`Could not write the Agent Multi-View schema: ${e}`);
    }
    try {
      if (!fs.existsSync(this.file.path)) this.file.writeIfUnchanged(this.config);
      this.config = this.file.reload() ?? this.config;
    } catch (e) {
      log.appendLine(`Could not initialize Agent Multi-View config files: ${e}`);
    }
    this.watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(root, `${CONFIG_DIR}/${CONFIG_FILENAME}`),
    );
    const schedule = () => {
      clearTimeout(this.pendingReload);
      this.pendingReload = setTimeout(() => this.reload(), 90);
    };
    this.watcher.onDidChange(schedule);
    this.watcher.onDidCreate(schedule);
    this.watcher.onDidDelete(schedule);
  }

  get configPath(): string | undefined {
    return this.file?.path;
  }

  get(): Config {
    return this.config;
  }

  update(transform: (c: Config) => Config, debounceMs = 120): Config {
    const next = normalize(transform(this.config));
    if (toJson(next) === toJson(this.config)) return this.config;
    this.config = next;
    if (this.file) {
      clearTimeout(this.pendingWrite);
      this.pendingWrite = setTimeout(() => this.flush(), debounceMs);
    }
    this.emitter.fire(next);
    return next;
  }

  reload(): void {
    try {
      const parsed = this.file?.reload();
      if (!parsed) return;
      clearTimeout(this.pendingWrite);
      this.pendingWrite = undefined;
      if (toJson(parsed) === toJson(this.config)) return;
      this.config = parsed;
      this.emitter.fire(parsed);
    } catch (e) {
      this.log.appendLine(`Failed to read config; keeping current: ${e}`);
    }
  }

  /** Writes the in-memory config now, unless the file changed underneath us (then that edit wins). */
  flush(): void {
    clearTimeout(this.pendingWrite);
    this.pendingWrite = undefined;
    try {
      if (this.file && !this.file.writeIfUnchanged(this.config)) this.reload();
    } catch (e) {
      this.log.appendLine(`Failed to write config: ${e}`);
    }
  }

  private writeSchema(): void {
    const target = path.join(this.root!, CONFIG_DIR, SCHEMA_FILENAME);
    assertInside(this.root!, path.dirname(target));
    const schema = fs.readFileSync(this.schemaSource);
    if (fs.existsSync(target) && fs.readFileSync(target).equals(schema)) return;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    writeAtomically(target, schema);
  }

  dispose(): void {
    if (this.pendingWrite) this.flush();
    clearTimeout(this.pendingReload);
    this.watcher?.dispose();
    this.emitter.dispose();
  }
}
