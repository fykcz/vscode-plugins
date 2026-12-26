import { isAbsolute, join, relative } from 'node:path';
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
    const edit = createEdit(loaded.root, { changes, files: files.filter(item => !silent.includes(item)) }, relation.path);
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
    const isSilent = updatesMarkdownLinks(root);
    if (isSilent) checkSaved(root, plan.files);
    const edit = createEdit(root, isSilent ? { ...plan, files: [] } : plan, 'common/header.d2');
    const unsaved = new Set(vscode.workspace.textDocuments.filter(({ isDirty }) => isDirty).map(({ uri }) => uri.fsPath));
    // Fired after the confirmation, which distinguishes a failure from a discarded preview.
    let isConfirmed = false;
    const listener = vscode.workspace.onWillRenameFiles(({ files }) => {
      isConfirmed ||= files.some(({ oldUri }) => oldUri.fsPath === toUri(root, database).fsPath);
    });
    let isApplied = await vscode.workspace.applyEdit(edit, { isRefactoring: true });
    listener.dispose();
    if (isApplied && isSilent) {
      isConfirmed = true;
      isApplied = await renameSilently(root, plan.files).then(() => true, () => false);
    }
    if (isApplied) {
      if (!isSilent) await saveMoved(toUri(root, database), toUri(root, name), unsaved);
      await showOutsideMentions(store, root, database);
    } else if (isConfirmed) {
      throw new Error(`Directory "${database}" could not be renamed, another program is probably using it. `
        + 'Texts in other files may already be changed, use Undo to return them.');
    }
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

/** `unchanged` is any existing file, see below. */
function createEdit(root: vscode.Uri, { changes, files }: Renaming, unchanged: string): vscode.WorkspaceEdit {
  const edit = new vscode.WorkspaceEdit();
  for (const { path, span, text, kind } of changes) edit.replace(toUri(root, path), toRange(span), text, METADATA[kind]);
  if (!changes.some(({ kind }) => METADATA[kind].needsConfirmation)) {
    // VS Code shows the preview only when something has to be confirmed. This entry changes nothing.
    edit.insert(toUri(root, unchanged), new vscode.Position(0, 0), '',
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
  for (const { from, to } of files) await vscode.workspace.fs.rename(toUri(root, from), toUri(root, to), { overwrite: false });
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

/**
 * After a refactoring VS Code saves the changed files, but in a renamed directory it looks for their old paths.
 * Files that had unsaved changes before are left to the user.
 */
async function saveMoved(from: vscode.Uri, to: vscode.Uri, unsaved: Set<string>): Promise<void> {
  if (!vscode.workspace.getConfiguration('files').get<boolean>('refactoring.autoSave', true)) return;
  for (const document of vscode.workspace.textDocuments) {
    const path = relative(to.fsPath, document.uri.fsPath);
    const isInside = document.uri.scheme === 'file' && !path.startsWith('..') && !isAbsolute(path);
    if (isInside && document.isDirty && !unsaved.has(join(from.fsPath, path))) await document.save();
  }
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
