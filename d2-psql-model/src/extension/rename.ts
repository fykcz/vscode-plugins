import * as vscode from 'vscode';
import { Model, type Relation } from '../core/model';
import { symbolAt } from '../core/navigation';
import { codeMentions, planRename, validateRename, type Documents, type TextChange } from '../core/rename';
import { toLocation, toRange, toUri } from './convert';
import type { LoadedModel, ModelStore } from './modelStore';
import type { Element } from './treeView';

const D2_FILES: vscode.DocumentSelector = { scheme: 'file', pattern: '**/*.d2' };

const METADATA: Record<TextChange['kind'], vscode.WorkspaceEditEntryMetadata> = {
  model: { label: 'Table and references to it', needsConfirmation: false },
  text: { label: 'Mentions in the text of documentation', needsConfirmation: true },
  'code block': { label: 'Mentions in code blocks of documentation', needsConfirmation: true },
};

/** Renaming that VS Code may be showing in the preview right now. */
interface Pending {
  root: vscode.Uri;
  oldName: string;
  newPath: string;
}

export function registerRename(store: ModelStore): vscode.Disposable {
  let pending: Pending | undefined;
  const prepare = async (loaded: LoadedModel, relation: Relation, name: string) => {
    const edit = await createEdit(loaded, relation, name);
    pending = { root: loaded.root, oldName: relation.name, newPath: renamedPath(relation, name) };
    return edit;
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
      void showCodeMentions(store, finished);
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

async function createEdit(loaded: LoadedModel, relation: Relation, name: string): Promise<vscode.WorkspaceEdit> {
  const { root, model } = loaded;
  const { changes, files } = planRename(model, relation, name, await readDocuments(loaded));
  const edit = new vscode.WorkspaceEdit();
  for (const { path, span, text, kind } of changes) edit.replace(toUri(root, path), toRange(span), text, METADATA[kind]);
  if (!changes.some(({ kind }) => METADATA[kind].needsConfirmation)) {
    // VS Code shows the preview only when something has to be confirmed. This entry changes nothing.
    edit.insert(toUri(root, relation.path), new vscode.Position(0, 0), '',
      { label: 'No mentions in the text of documentation', needsConfirmation: true });
  }
  // Files go last, the changes above use their original paths.
  for (const { from, to } of files) edit.renameFile(toUri(root, from), toUri(root, to), {}, METADATA.model);
  return edit;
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
