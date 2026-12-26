import * as vscode from 'vscode';
import type { Table } from '../core/d2';
import { updateColumns, type History } from '../core/documentation';
import { parseD2 } from '../core/parser';
import { toTextEdit, toUri } from './convert';
import type { ModelStore } from './modelStore';

const CHANGE_DELAY_MS = 300;

/** Keeps section "Sloupce" of the documentation in step with saved D2 files. */
export function registerDocumentationUpdates(store: ModelStore): vscode.Disposable {
  /** Tables as they were saved last time, by path of the D2 file. */
  const saved = new Map<string, Table | undefined>();
  const removed = new Map<string, History['removed']>();
  const timers = new Map<string, NodeJS.Timeout>();

  const remember = (document: vscode.TextDocument) => {
    if (document.uri.scheme !== 'file' || !document.fileName.endsWith('.d2') || document.isDirty) return;
    const { tables, problems } = parseD2(document.getText());
    // A half-written table must not become the one to compare with.
    if (problems.length === 0) saved.set(document.uri.fsPath, tables[0]);
  };

  const update = async (document: vscode.TextDocument): Promise<void> => {
    const file = store.locate(document.uri);
    const relation = file?.model.relationAt(file.path);
    if (!file || !relation?.table) return;
    if (!vscode.workspace.getConfiguration('d2PsqlModel', document.uri).get<boolean>('updateDocumentationOnSave', true)) return;
    // Automatic saving comes also in the middle of writing. Rows that cannot be read yet would lose their documentation.
    if (relation.file.problems.length > 0 || relation.table.rows.length === 0) return;

    const key = document.uri.fsPath;
    if (!removed.has(key)) removed.set(key, new Map());
    const edit = updateColumns(file.model, relation, { previous: saved.get(key), removed: removed.get(key)! });
    if (!edit) return;
    const documentation = await vscode.workspace.openTextDocument(toUri(file.root, file.path.replace(/\.d2$/, '.md')));
    // Changes that the user has not saved yet are left to the user.
    const hadUnsavedChanges = documentation.isDirty;
    const workspaceEdit = new vscode.WorkspaceEdit();
    workspaceEdit.set(documentation.uri, [toTextEdit(documentation, edit)]);
    if (await vscode.workspace.applyEdit(workspaceEdit) && !hadUnsavedChanges) await documentation.save();
  };

  vscode.workspace.textDocuments.forEach(remember);
  return vscode.Disposable.from(
    vscode.workspace.onDidOpenTextDocument(remember),
    // The text changes without unsaved changes when the file was changed outside the editor. VS Code reports
    // a change before it marks the document as unsaved, so it has to be found out later.
    vscode.workspace.onDidChangeTextDocument(({ document }) => {
      if (!document.fileName.endsWith('.d2')) return;
      clearTimeout(timers.get(document.uri.fsPath));
      timers.set(document.uri.fsPath, setTimeout(() => remember(document), CHANGE_DELAY_MS));
    }),
    { dispose: () => timers.forEach(timer => clearTimeout(timer)) },
    vscode.workspace.onDidSaveTextDocument(document => {
      if (!document.fileName.endsWith('.d2')) return;
      clearTimeout(timers.get(document.uri.fsPath));
      // The columns are compared before the first waiting, so the saved table can be replaced right away.
      void update(document);
      remember(document);
    }),
  );
}
