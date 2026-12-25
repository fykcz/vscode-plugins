import * as vscode from 'vscode';
import {
  createRelation, schemasOf, validateDescription, validateName, type NewRelation,
} from '../core/creation';
import type { Schema } from '../core/model';
import { toTextEdit, toUri } from './convert';
import type { LoadedModel, ModelStore } from './modelStore';
import type { Element } from './treeView';

type Place = LoadedModel & { schema: Schema };

export function registerCreation(store: ModelStore): vscode.Disposable {
  return vscode.Disposable.from(
    vscode.commands.registerCommand('d2PsqlModel.newTable', (element?: Element) => create(store, 'table', element)),
    vscode.commands.registerCommand('d2PsqlModel.newView', (element?: Element) => create(store, 'view', element)),
  );
}

/** Asks for everything first; leaving any of the questions changes nothing. */
async function create(store: ModelStore, kind: NewRelation['kind'], element?: Element): Promise<void> {
  const place = schemaOfElement(element) ?? await pickSchema(store);
  if (!place) return;
  const { model, schema } = place;
  const title = `New ${kind} in ${schema.database}/${schema.schema}`;

  const name = await vscode.window.showInputBox({
    title,
    prompt: kind === 'view' ? 'Name of the view, ending with "_view"' : 'Name of the table',
    ignoreFocusOut: true,
    validateInput: text => validateName(model, schema, kind, text.trim()),
  });
  if (name === undefined) return;
  const description = await vscode.window.showInputBox({
    title,
    prompt: 'Short description, starting with a capital letter and without a period at the end',
    ignoreFocusOut: true,
    validateInput: validateDescription,
  });
  if (description === undefined) return;

  let hasAuditColumns = false;
  if (kind === 'table') {
    const choices = [
      { label: 'With audit columns', description: 'created_at, created_by, updated_at, updated_by', value: true },
      { label: 'Without audit columns', value: false },
    ];
    const choice = await vscode.window.showQuickPick(choices, { title, ignoreFocusOut: true });
    if (!choice) return;
    hasAuditColumns = choice.value;
  }
  // The model may have been loaded again while the questions were open.
  const current = store.models.find(({ root }) => root.fsPath === place.root.fsPath);
  if (current) await applyCreation(current, { ...schema, kind, name: name.trim(), description, hasAuditColumns });
}

/** Creates the files, updates the schema README and opens the new D2 file. */
export async function applyCreation({ root, model }: LoadedModel, relation: NewRelation): Promise<void> {
  const { files, readme, gitkeep, d2Path } = createRelation(model, relation);
  const edit = new vscode.WorkspaceEdit();
  for (const [path, text] of files) {
    // Without `overwrite` the whole edit fails when the file exists.
    edit.createFile(toUri(root, path), { contents: Buffer.from(text, 'utf8') });
  }
  edit.deleteFile(toUri(root, gitkeep), { ignoreIfNotExists: true });

  let document: vscode.TextDocument | undefined;
  if (readme) {
    document = await vscode.workspace.openTextDocument(toUri(root, readme.path));
    edit.set(document.uri, [toTextEdit(document, readme.edit)]);
  }
  const hadUnsavedChanges = document?.isDirty;
  if (!await vscode.workspace.applyEdit(edit)) {
    void vscode.window.showErrorMessage(`Files of "${relation.name}" could not be created.`);
    return;
  }
  // Changes that the user has not saved yet are left to the user.
  if (document && !hadUnsavedChanges) await document.save();
  await vscode.window.showTextDocument(toUri(root, d2Path));
}

function schemaOfElement(element: Element | undefined): Place | undefined {
  if (element?.node?.kind !== 'schema') return undefined;
  const [database = '', schema = ''] = element.node.id.split('/');
  return { root: element.root, model: element.model, schema: { database, schema } };
}

async function pickSchema(store: ModelStore): Promise<Place | undefined> {
  const items = store.models.flatMap(({ root, model }) => schemasOf(model).map(schema => ({
    label: `${schema.database}/${schema.schema}`,
    description: store.models.length > 1 ? vscode.workspace.asRelativePath(root) : undefined,
    place: { root, model, schema },
  })));
  const picked = items.length > 1
    ? await vscode.window.showQuickPick(items, { placeHolder: 'Schema for the new item' })
    : items[0];
  return picked?.place;
}
