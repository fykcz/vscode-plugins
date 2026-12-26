import { existsSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { dirname, extname, isAbsolute, join, relative } from 'node:path';
import * as vscode from 'vscode';
import { isRoot, loadModel } from '../core/loader';
import { Model } from '../core/model';

export interface LoadedModel {
  root: vscode.Uri;
  model: Model;
}

const MODEL_EXTENSIONS = new Set(['.d2', '.md', '.json']);
const IGNORED_PATH = /\/(?:node_modules|\.git)(?:\/|$)/;
const REFRESH_DELAY_MS = 200;

/**
 * Keeps the models of the workspace in memory and in step with the editor and the disk.
 * The text of an open document has precedence over the disk.
 */
export class ModelStore implements vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<void>();
  /** Fired after any model changed, or after the list of models changed. */
  readonly onDidChange = this.changed.event;

  private loaded: LoadedModel[] = [];
  private rootWatchers: vscode.Disposable[] = [];
  private readonly subscriptions: vscode.Disposable[] = [];
  /** Increased by every refresh, so that a slower older one can recognize it is obsolete. */
  private generation = 0;
  private refreshTimer: NodeJS.Timeout | undefined;

  constructor(private readonly log: vscode.LogOutputChannel) {
    const layout = vscode.workspace.createFileSystemWatcher('**/*', false, true, false);
    this.subscriptions.push(
      this.changed,
      layout,
      layout.onDidCreate(uri => this.inBackground(this.detectNewModel(uri))),
      layout.onDidDelete(uri => {
        if (this.loaded.some(({ root }) => contains(uri.fsPath, join(root.fsPath, 'common', 'header.d2')))) {
          this.scheduleRefresh();
        }
      }),
      vscode.workspace.onDidChangeWorkspaceFolders(() => this.refreshInBackground()),
      vscode.workspace.onDidChangeConfiguration(event => {
        if (event.affectsConfiguration('d2PsqlModel.roots')) this.refreshInBackground();
      }),
      vscode.workspace.onDidOpenTextDocument(document => this.useDocument(document)),
      vscode.workspace.onDidChangeTextDocument(event => this.useDocument(event.document)),
      // Closing may discard unsaved changes.
      vscode.workspace.onDidCloseTextDocument(document => this.inBackground(this.readFromDisk(document.uri))),
    );
  }

  get models(): readonly LoadedModel[] {
    return this.loaded;
  }

  /** Finds the model containing the file and the path of the file relative to the model root. */
  locate(uri: vscode.Uri): (LoadedModel & { path: string }) | undefined {
    if (uri.scheme !== 'file') return undefined;
    for (const item of this.loaded) {
      const path = relative(item.root.fsPath, uri.fsPath);
      if (path !== '' && !path.startsWith('..') && !isAbsolute(path)) {
        return { ...item, path: path.replaceAll('\\', '/') };
      }
    }
    return undefined;
  }

  /** Detects the model roots again and loads all models from the disk. */
  async refresh(): Promise<void> {
    const generation = ++this.generation;
    const started = performance.now();
    const roots = await this.findRoots();
    // Watching starts before loading, so that no change is lost in between.
    const watchers = roots.map(root => this.watch(root));
    const results = await Promise.allSettled(roots.map(async root => ({ root, model: await loadModel(root.fsPath) })));
    if (generation !== this.generation) {
      watchers.forEach(watcher => watcher.dispose());
      return;
    }

    this.rootWatchers.forEach(watcher => watcher.dispose());
    this.rootWatchers = watchers;
    this.loaded = [];
    results.forEach((result, i) => {
      if (result.status === 'fulfilled') this.loaded.push(result.value);
      else this.log.error(`Cannot load model ${roots[i]!.fsPath}`, result.reason);
    });
    for (const document of vscode.workspace.textDocuments) {
      // Documents of deleted files stay in memory for a while and must not return to the model.
      const file = this.locate(document.uri);
      if (file && (file.model.has(file.path) || document.isDirty || existsSync(document.uri.fsPath))) this.setText(document);
    }
    this.log.info(`Loaded ${this.loaded.length} model(s) in ${Math.round(performance.now() - started)} ms`);
    this.changed.fire();
  }

  dispose(): void {
    this.generation++;
    clearTimeout(this.refreshTimer);
    [...this.rootWatchers, ...this.subscriptions].forEach(item => item.dispose());
  }

  /** Looks for models again when something outside the known ones may have completed a new one. */
  private async detectNewModel(uri: vscode.Uri): Promise<void> {
    if (this.locate(uri) || IGNORED_PATH.test(uri.path)) return;
    // A moved directory is reported as a single event without its files.
    if (uri.path.endsWith('.d2') || await isDirectory(uri.fsPath)) this.scheduleRefresh();
  }

  /** Copying a model creates many files at once, one refresh after the last of them is enough. */
  private scheduleRefresh(): void {
    clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => this.refreshInBackground(), REFRESH_DELAY_MS);
  }

  private async findRoots(): Promise<vscode.Uri[]> {
    const folders = (vscode.workspace.workspaceFolders ?? []).filter(folder => folder.uri.scheme === 'file');
    const configured = vscode.workspace.getConfiguration('d2PsqlModel').get<string[]>('roots', []);
    const paths = new Set<string>();

    if (configured.length > 0) {
      for (const path of configured) {
        const candidates = isAbsolute(path) ? [path] : folders.map(folder => join(folder.uri.fsPath, path));
        const existing: string[] = [];
        for (const candidate of candidates) {
          if (await isDirectory(candidate)) existing.push(candidate);
        }
        if (existing.length === 0) this.log.warn(`Directory "${path}" from d2PsqlModel.roots does not exist`);
        existing.forEach(candidate => paths.add(vscode.Uri.file(candidate).fsPath));
      }
    } else {
      for (const header of await vscode.workspace.findFiles('**/common/header.d2', '**/node_modules/**')) {
        const root = dirname(dirname(header.fsPath));
        if (header.scheme === 'file' && await isRoot(root)) paths.add(root);
      }
    }
    return [...paths].sort().map(path => vscode.Uri.file(path));
  }

  private watch(root: vscode.Uri): vscode.Disposable {
    const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(root, '**/*'));
    const update = (uri: vscode.Uri) => this.inBackground(this.readFromDisk(uri));
    return vscode.Disposable.from(
      watcher,
      watcher.onDidCreate(update),
      watcher.onDidChange(uri => {
        if (MODEL_EXTENSIONS.has(extname(uri.fsPath))) update(uri);
      }),
      watcher.onDidDelete(uri => {
        const file = this.locate(uri);
        if (!file) return;
        // A deleted directory is reported as a single event without its files.
        const removed = file.model.paths().filter(path => path === file.path || path.startsWith(`${file.path}/`));
        removed.forEach(path => file.model.removeFile(path));
        if (removed.length > 0) this.changed.fire();
      }),
    );
  }

  /** Updates one file. A new directory, which is reported without its files, reloads everything. */
  private async readFromDisk(uri: vscode.Uri): Promise<void> {
    const file = this.locate(uri);
    if (!file) return;
    if (!Model.accepts(file.path)) {
      if (await isDirectory(uri.fsPath)) await this.refresh();
      return;
    }
    const text = await readFile(uri.fsPath, 'utf8').catch(() => undefined);
    // The document may have been opened or the models reloaded in the meantime.
    if (this.locate(uri)?.model !== file.model) return;
    const document = this.findOpen(uri);
    if (document) {
      // VS Code keeps documents open for a while after their editors are closed, even when the file is
      // deleted. The text has to return to the model when such a file appears again.
      if (text !== undefined) this.useDocument(document);
      return;
    }
    if (text === undefined) file.model.removeFile(file.path);
    else file.model.setFile(file.path, text);
    this.changed.fire();
  }

  private findOpen(uri: vscode.Uri): vscode.TextDocument | undefined {
    return vscode.workspace.textDocuments.find(document => !document.isClosed && document.uri.fsPath === uri.fsPath);
  }

  private useDocument(document: vscode.TextDocument): void {
    if (this.setText(document)) this.changed.fire();
  }

  private setText(document: vscode.TextDocument): boolean {
    const file = this.locate(document.uri);
    if (!file || !Model.accepts(file.path)) return false;
    const text = document.getText();
    if (file.model.text(file.path) === text) return false;
    file.model.setFile(file.path, text);
    return true;
  }

  private refreshInBackground(): void {
    this.inBackground(this.refresh());
  }

  private inBackground(work: Promise<void>): void {
    work.catch(error => this.log.error('Cannot update the model', error));
  }
}

function isDirectory(path: string): Promise<boolean> {
  return stat(path).then(s => s.isDirectory(), () => false);
}

/** Tells whether the path is the directory itself or lies inside it. */
function contains(directory: string, path: string): boolean {
  const inner = relative(directory, path);
  return !inner.startsWith('..') && !isAbsolute(inner);
}
