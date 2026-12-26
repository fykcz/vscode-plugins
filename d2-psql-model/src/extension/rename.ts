import { isAbsolute, relative } from 'node:path';
import * as vscode from 'vscode';
import { planDatabaseRename, validateDatabaseName } from '../core/databases';
import { Model, type Relation } from '../core/model';
import { symbolAt } from '../core/navigation';
import { codeMentions, planRename, validateRename, type Documents, type Renaming, type TextChange } from '../core/rename';
import { toLocation, toRange, toUri } from './convert';
import { askForName as askForDatabaseName, directories } from './databases';
import type { LoadedModel, ModelStore } from './modelStore';
import type { Element } from './treeView';

const D2_FILES: vscode.DocumentSelector = { scheme: 'file', pattern: '**/*.d2' };

const SAVE_TIMEOUT_MS = 5_000;

const METADATA: Record<TextChange['kind'], vscode.WorkspaceEditEntryMetadata> = {
  model: { label: 'Renaming and references', needsConfirmation: false },
  text: { label: 'Mentions in the text of documentation', needsConfirmation: true },
  'code block': { label: 'Mentions in code blocks of documentation', needsConfirmation: true },
};

/** Renaming that VS Code may be showing in the preview right now. */
interface Pending {
  root: vscode.Uri;
  oldName: string;
  /** D2 file of the table. */
  newPath: string;
  /** Files to be renamed after the confirmation, see `updatesMarkdownLinks`. */
  silent: Renaming['files'];
}

export function registerRename(store: ModelStore): vscode.Disposable {
  let pending: Pending | undefined;
  const prepare = async (loaded: LoadedModel, relation: Relation, name: string) => {
    const { changes, files } = planRename(loaded.model, relation, name, await readDocuments(loaded));
    const silent = updatesMarkdownLinks(loaded.root) ? files.filter(({ from }) => from.endsWith('.md')) : [];
    checkSaved(loaded.root, silent);
    const edit = createEdit(loaded.root, { changes, files: files.filter(item => !silent.includes(item)) });
    pending = { root: loaded.root, oldName: relation.name, newPath: renamedPath(relation, name), silent };
    return edit;
  };
  const renameDatabase = async ({ root, node }: Element, newName: unknown) => {
    const database = node!.label;
    const existing = await directories(root);
    const name = typeof newName === 'string' ? newName : await askForDatabaseName(
      `Rename database ${database}`, 'New name. All changes are shown before they are made.', existing, validateDatabaseName, database);
    // The model may have been loaded again while the question was open.
    const loaded = store.models.find(item => item.root.fsPath === root.fsPath);
    if (!name || name === database || !loaded) return;
    const plan = planDatabaseRename(loaded.model, database, name, await readDocuments(loaded));
    checkSaved(root, plan.files);
    // When a directory cannot be renamed within the edit, VS Code does not save the changed texts, so it follows after them.
    const edit = createEdit(root, { ...plan, files: [] });
    // Without any text there is nothing to preview, e.g. when only the directory remained after a previous failure.
    if (plan.changes.length > 0 && !await vscode.workspace.applyEdit(edit, { isRefactoring: true })) return;
    try {
      await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: `Renaming database ${database} to ${name}` },
        () => renameSilently(root, plan.files));
    } catch (error) {
      throw new Error(`Directory "${database}" could not be renamed, another program is probably using it. `
        + `Texts are already changed: rename the directory to "${name}" yourself, or use Undo to return them. ${String(error)}`);
    }
    await showOutsideMentions(store, root, database);
  };

  return vscode.Disposable.from(
    vscode.languages.registerRenameProvider(D2_FILES, {
      prepareRename: (document, position) => {
        const { relation, range } = relationAt(store, document, position);
        return { range, placeholder: relation.name };
      },
      provideRenameEdits: async (document, position, newName) => {
        const { loaded, relation } = relationAt(store, document, position);
        const reason = validateRename(loaded.model, relation, newName);
        if (reason) throw new Error(reason);
        return newName === relation.name ? undefined : prepare(loaded, relation, newName);
      },
    }),
    // The context menu passes also the list of selected elements as the second argument.
    vscode.commands.registerCommand('d2PsqlModel.tree.rename', async (element: Element, newName?: unknown) => {
      if (element.node?.kind === 'database') return renameDatabase(element, newName);
      const path = element.node?.item?.path;
      const find = () => {
        const loaded = store.models.find(({ root }) => root.fsPath === element.root.fsPath);
        const relation = path === undefined ? undefined : loaded?.model.relationAt(path);
        return loaded && relation && { loaded, relation };
      };
      const before = find();
      if (!before) return;
      const name = typeof newName === 'string' ? newName : await askForName(before.loaded.model, before.relation);
      // The model may have been loaded again while the question was open.
      const current = find();
      if (!name || !current || name === current.relation.name) return;
      const edit = await prepare(current.loaded, current.relation, name);
      await vscode.workspace.applyEdit(edit, { isRefactoring: true });
    }),
    // Fired after the changes were confirmed in the preview, no matter where the renaming started.
    vscode.workspace.onDidRenameFiles(({ files }) => {
      const finished = pending;
      if (!finished) return;
      const newUri = toUri(finished.root, finished.newPath);
      if (!files.some(file => file.newUri.fsPath === newUri.fsPath)) return;
      pending = undefined;
      void finish(store, finished);
    }),
  );
}

function relationAt(store: ModelStore, document: vscode.TextDocument, position: vscode.Position) {
  const file = store.locate(document.uri);
  const symbol = file && symbolAt(file.model, file.path, position);
  const relation = symbol?.kind === 'relation' && symbol.relations.length === 1 ? symbol.relations[0] : undefined;
  if (!file || !symbol || !relation) throw new Error('Only names of tables and views can be renamed.');
  // Imports contain a path in front of the name.
  const range = toRange(symbol.span);
  const start = range.start.translate(0, Math.max(0, document.getText(range).lastIndexOf(relation.name)));
  return { loaded: file, relation, range: new vscode.Range(start, start.translate(0, relation.name.length)) };
}

function askForName(model: Model, relation: Relation): Thenable<string | undefined> {
  return vscode.window.showInputBox({
    title: `Rename ${relation.kind} ${relation.name}`,
    prompt: 'New name. All changes are shown before they are made.',
    value: relation.name,
    ignoreFocusOut: true,
    validateInput: text => validateRename(model, relation, text),
  });
}

export function createEdit(root: vscode.Uri, { changes, files }: Renaming): vscode.WorkspaceEdit {
  const edit = new vscode.WorkspaceEdit();
  for (const { path, span, text, kind } of changes) edit.replace(toUri(root, path), toRange(span), text, METADATA[kind]);
  const first = changes[0];
  if (first && !changes.some(({ kind }) => METADATA[kind].needsConfirmation)) {
    // VS Code shows the preview only when something has to be confirmed. This entry changes nothing, so it belongs
    // to a file that is changed anyway; another file would only confuse the user.
    edit.insert(toUri(root, first.path), new vscode.Position(0, 0), '',
      { label: 'Nothing else to confirm', needsConfirmation: true });
  }
  // Files go last, the changes above use their original paths.
  for (const { from, to } of files) edit.renameFile(toUri(root, from), toUri(root, to), {}, METADATA.model);
  return edit;
}

async function finish(store: ModelStore, renaming: Pending): Promise<void> {
  try {
    await renameSilently(renaming.root, renaming.silent);
  } catch (error) {
    const names = renaming.silent.map(({ from, to }) => `${from} → ${to}`).join(', ');
    void vscode.window.showErrorMessage(`Documentation could not be renamed, rename it yourself: ${names}. ${String(error)}`);
  }
  await showCodeMentions(store, renaming);
}

/**
 * VS Code can change links by itself after a Markdown file or a directory is renamed. It takes positions of the links
 * from the text before our changes, which damages the lines. Such files are therefore renamed without the event
 * it waits for; all links are already changed by this extension.
 */
function updatesMarkdownLinks(root: vscode.Uri): boolean {
  return vscode.workspace.getConfiguration('markdown', root).get<string>('updateLinksOnFileMove.enabled', 'never') !== 'never';
}

/** Unsaved changes would not move with a silently renamed file. */
function checkSaved(root: vscode.Uri, files: Renaming['files']): void {
  const unsaved = documentsIn(root, files).find(({ isDirty }) => isDirty);
  if (unsaved) throw new Error(`Save "${vscode.workspace.asRelativePath(unsaved.uri)}" first.`);
}

/** Open editors follow the renamed files. */
async function renameSilently(root: vscode.Uri, files: Renaming['files']): Promise<void> {
  await Promise.all(documentsIn(root, files).map(waitUntilSaved));
  for (const { from, to } of files) {
    const [source, target] = [toUri(root, from), toUri(root, to)];
    const { type } = await vscode.workspace.fs.stat(source);
    if (type === vscode.FileType.Directory) await moveContent(source, target);
    else await vscode.workspace.fs.rename(source, target, { overwrite: false });
  }
}

/**
 * Windows does not rename a directory while a program watches a directory inside, which VS Code itself does when it
 * validates Markdown links. VS Code would try it again for a minute. Files can be moved even then. After a failure
 * they are returned.
 */
async function moveContent(source: vscode.Uri, target: vscode.Uri): Promise<void> {
  const { fs } = vscode.workspace;
  const directories: { from: vscode.Uri; to: vscode.Uri }[] = [];
  const files: { from: vscode.Uri; to: vscode.Uri }[] = [];
  const collect = async (from: vscode.Uri, to: vscode.Uri): Promise<void> => {
    directories.push({ from, to });
    for (const [name, type] of await fs.readDirectory(from)) {
      const item = { from: vscode.Uri.joinPath(from, name), to: vscode.Uri.joinPath(to, name) };
      if (type === vscode.FileType.Directory) await collect(item.from, item.to);
      else files.push(item);
    }
  };
  await collect(source, target);

  const moved: typeof files = [];
  try {
    for (const { to } of directories) await fs.createDirectory(to);
    for (const item of files) {
      await fs.rename(item.from, item.to, { overwrite: false });
      moved.push(item);
    }
  } catch (error) {
    for (const { from, to } of moved.reverse()) await fs.rename(to, from, { overwrite: false });
    await deleteEmpty(directories.map(({ to }) => to));
    throw error;
  }
  if (!await deleteEmpty(directories.map(({ from }) => from))) {
    void vscode.window.showWarningMessage(
      `All files were moved, but the old directory "${vscode.workspace.asRelativePath(source)}" is used by another program. Delete it yourself.`);
  }
}

/** Deletes directories listed from the outermost; one that is not empty or is in use remains. */
async function deleteEmpty(directories: vscode.Uri[]): Promise<boolean> {
  let isComplete = true;
  for (const directory of directories.toReversed()) {
    try {
      await vscode.workspace.fs.delete(directory, { recursive: false, useTrash: false });
    } catch {
      isComplete = false;
    }
  }
  return isComplete;
}

/** VS Code saves the changed files at the same time. The result of `save` is then negative, so the state decides. */
async function waitUntilSaved(document: vscode.TextDocument): Promise<void> {
  const deadline = Date.now() + SAVE_TIMEOUT_MS;
  while (document.isDirty) {
    if (Date.now() > deadline) throw new Error(`"${vscode.workspace.asRelativePath(document.uri)}" could not be saved.`);
    if (!await document.save()) await new Promise(resolve => setTimeout(resolve, 50));
  }
}

/** Documents of the files, or of all files in them when they are directories. */
function documentsIn(root: vscode.Uri, files: Renaming['files']): vscode.TextDocument[] {
  return vscode.workspace.textDocuments.filter(({ uri }) => uri.scheme === 'file' && files.some(({ from }) => {
    const path = relative(toUri(root, from).fsPath, uri.fsPath);
    return !path.startsWith('..') && !isAbsolute(path);
  }));
}

/** Lists the files where the old name remains in inline code, which may also mean a column or anything else. */
async function showCodeMentions(store: ModelStore, { root, oldName, newPath }: Pending): Promise<void> {
  await store.refresh();
  const loaded = store.models.find(item => item.root.fsPath === root.fsPath);
  if (!loaded) return;
  const locations = codeMentions(oldName, await readDocuments(loaded)).map(location => toLocation(root, location));
  if (locations.length === 0) return;
  const editor = await vscode.window.showTextDocument(toUri(root, newPath), { preview: false });
  const name = loaded.model.relationAt(newPath)?.table?.name.span;
  const position = name ? toRange(name).start : editor.selection.start;
  await vscode.commands.executeCommand('editor.action.showReferences', editor.document.uri, position, locations);
  const fileCount = new Set(locations.map(({ uri }) => uri.path)).size;
  void vscode.window.showInformationMessage(
    `\`${oldName}\` remains in backticks at ${locations.length} place(s) in ${fileCount} documentation file(s).`);
}

/** Lists files outside the model that contain the old name in the Search view; the extension does not change them. */
async function showOutsideMentions(store: ModelStore, root: vscode.Uri, oldName: string): Promise<void> {
  await store.refresh();
  const folders = vscode.workspace.workspaceFolders ?? [];
  const excluded = folders.flatMap(folder => {
    const path = relative(folder.uri.fsPath, root.fsPath).replaceAll('\\', '/');
    if (path.startsWith('..') || isAbsolute(path)) return [];
    return [['.', ...(folders.length > 1 ? [folder.name] : []), ...(path === '' ? [] : [path])].join('/')];
  });
  // The model is the whole workspace, nothing is outside.
  if (excluded.includes('.')) return;
  await vscode.commands.executeCommand('workbench.action.findInFiles', {
    query: oldName,
    filesToInclude: '',
    filesToExclude: excluded.join(', '),
    isRegex: false,
    isCaseSensitive: true,
    matchWholeWord: true,
    triggerSearch: true,
  });
}

/** All Markdown files of the model, also those outside its index such as the common README. */
async function readDocuments({ root, model }: LoadedModel): Promise<Documents> {
  const documents = new Map(model.paths().filter(path => path.endsWith('.md')).map(path => [path, model.text(path)!]));
  const uris = await vscode.workspace.findFiles(new vscode.RelativePattern(root, '**/*.md'), '**/node_modules/**');
  await Promise.all(uris.map(async uri => {
    const path = uri.path.slice(root.path.length + 1);
    if (Model.accepts(path)) return;
    const open = vscode.workspace.textDocuments.find(document => document.uri.fsPath === uri.fsPath);
    documents.set(path, open?.getText() ?? Buffer.from(await vscode.workspace.fs.readFile(uri)).toString('utf8'));
  }));
  return documents;
}

function renamedPath({ path }: Relation, name: string): string {
  return path.replace(/[^/]+\.d2$/, `${name}.d2`);
}
