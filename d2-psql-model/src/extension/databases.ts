import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import * as vscode from 'vscode';
import { validateDescription } from '../core/creation';
import {
  createCommonFiles, createCommonReadme, createSchema, validateDatabaseName, validateSchemaName, type NewSchema,
} from '../core/databases';
import { toTextEdit, toUri } from './convert';
import type { ModelStore } from './modelStore';
import type { Element } from './treeView';

const DEFAULT_SCHEMA = 'public';

export function registerDatabases(store: ModelStore): vscode.Disposable {
  return vscode.Disposable.from(
    vscode.commands.registerCommand('d2PsqlModel.newDatabase', (element?: Element) => newDatabase(store, element)),
    vscode.commands.registerCommand('d2PsqlModel.newSchema', (element?: Element) => newSchema(store, element)),
  );
}

async function newDatabase(store: ModelStore, element?: Element): Promise<void> {
  const root = element?.root ?? await pickRoot(store);
  if (!root) return;
  const title = 'New database';
  const database = await askForName(title, 'Name of the database', await directories(root), validateDatabaseName);
  if (!database) return;
  const description = await askForDescription(title, DEFAULT_SCHEMA);
  if (description === undefined) return;
  await applySchema(store, root, { database, schema: DEFAULT_SCHEMA, description });
}

async function newSchema(store: ModelStore, element?: Element): Promise<void> {
  const place = element?.node?.kind === 'database' ? { root: element.root, database: element.node.label } : await pickDatabase(store);
  if (!place) return;
  const { root, database } = place;
  const title = `New schema in ${database}`;
  const schema = await askForName(title, 'Name of the schema', await directories(toUri(root, database)), validateSchemaName);
  if (!schema) return;
  const description = await askForDescription(title, schema);
  if (description === undefined) return;
  await applySchema(store, root, { database, schema, description });
}

/** Creates the schema, and also the shared files when there is no model in the directory yet. */
export async function applySchema(store: ModelStore, root: vscode.Uri, schema: NewSchema): Promise<void> {
  const isNewModel = !existsSync(join(root.fsPath, 'common', 'header.d2'));
  const readmeUri = toUri(root, 'README.md');
  const edit = new vscode.WorkspaceEdit();
  const create = (path: string, text: string) =>
    edit.createFile(toUri(root, path), { contents: Buffer.from(text, 'utf8') });

  let commonReadme: vscode.TextDocument | undefined;
  let commonReadmeText: string | undefined;
  if (isNewModel) {
    for (const [path, text] of createCommonFiles()) {
      if (!existsSync(toUri(root, path).fsPath)) create(path, text);
    }
    // An existing README belongs to the project, not to the model.
    if (!existsSync(readmeUri.fsPath)) create('README.md', commonReadmeText = createCommonReadme(schema));
  } else if (existsSync(readmeUri.fsPath)) {
    commonReadme = await vscode.workspace.openTextDocument(readmeUri);
    commonReadmeText = commonReadme.getText();
  }

  const header = isNewModel ? '' : await readFile(join(root.fsPath, 'common', 'header.d2'), 'utf8');
  const { files, readme } = createSchema(schema, commonReadmeText, header.includes('\r\n') ? '\r\n' : '\n');
  for (const [path, text] of files) create(path, text);
  if (commonReadme && readme) edit.set(commonReadme.uri, [toTextEdit(commonReadme, readme.edit)]);

  const hadUnsavedChanges = commonReadme?.isDirty;
  if (!await vscode.workspace.applyEdit(edit)) {
    void vscode.window.showErrorMessage(`Files of "${schema.database}/${schema.schema}" could not be created.`);
    return;
  }
  // Changes that the user has not saved yet are left to the user.
  if (commonReadme && !hadUnsavedChanges) await commonReadme.save();
  await store.refresh();
  await vscode.window.showTextDocument(toUri(root, `${schema.database}/${schema.schema}/README.md`));
}

/** Root of the only model, a picked one, or the place for a new model when there is none. */
async function pickRoot(store: ModelStore): Promise<vscode.Uri | undefined> {
  if (store.models.length > 0) return pick(store.models.map(({ root }) => root), 'Model for the new database');

  const folders = (vscode.workspace.workspaceFolders ?? []).filter(({ uri }) => uri.scheme === 'file').map(({ uri }) => uri);
  if (folders.length === 0) {
    void vscode.window.showInformationMessage('Open a folder first, the model will be created in it.');
    return undefined;
  }
  // The setting replaces the detection, so a model created elsewhere would not be found.
  const configured = vscode.workspace.getConfiguration('d2PsqlModel').get<string[]>('roots', []);
  const candidates = configured.length === 0 ? folders : configured.flatMap(path =>
    isAbsolute(path) ? [vscode.Uri.file(path)] : folders.map(folder => vscode.Uri.joinPath(folder, path)));
  const root = await pick(candidates, 'Directory for the new model');
  if (!root) return undefined;
  const answer = await vscode.window.showInformationMessage(
    'There is no D2 model in this workspace. Create a new one?',
    { modal: true, detail: `Shared files and the database will be created in ${root.fsPath}` }, 'Create');
  return answer === 'Create' ? root : undefined;
}

async function pickDatabase(store: ModelStore): Promise<{ root: vscode.Uri; database: string } | undefined> {
  const items = store.models.flatMap(({ root, model }) =>
    [...new Set(model.schemas.map(({ database }) => database))].map(database => ({
      label: database,
      description: store.models.length > 1 ? vscode.workspace.asRelativePath(root) : undefined,
      root,
      database,
    })));
  return items.length > 1 ? vscode.window.showQuickPick(items, { placeHolder: 'Database for the new schema' }) : items[0];
}

async function pick(uris: vscode.Uri[], placeHolder: string): Promise<vscode.Uri | undefined> {
  if (uris.length <= 1) return uris[0];
  const items = uris.map(uri => ({ label: vscode.workspace.asRelativePath(uri), description: uri.fsPath, uri }));
  return (await vscode.window.showQuickPick(items, { placeHolder }))?.uri;
}

export function askForName(
  title: string, prompt: string, existing: string[], validate: (name: string, existing: string[]) => string | undefined, value = '',
): Thenable<string | undefined> {
  return vscode.window.showInputBox({
    title,
    prompt,
    value,
    ignoreFocusOut: true,
    validateInput: text => text === value && value !== '' ? undefined : validate(text, existing),
  });
}

function askForDescription(title: string, schema: string): Thenable<string | undefined> {
  return vscode.window.showInputBox({
    title,
    prompt: `Short description of schema "${schema}" for the common README, without a period at the end`,
    ignoreFocusOut: true,
    validateInput: validateDescription,
  });
}

/** Names of directories in the directory, which may not exist yet. */
export async function directories(uri: vscode.Uri): Promise<string[]> {
  const entries = await readdir(uri.fsPath, { withFileTypes: true }).catch(() => []);
  return entries.filter(entry => entry.isDirectory()).map(({ name }) => name);
}
