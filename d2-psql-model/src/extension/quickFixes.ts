import * as vscode from 'vscode';
import { updateColumns } from '../core/documentation';
import { toTextEdit } from './convert';
import type { ModelStore } from './modelStore';

const MD_FILES: vscode.DocumentSelector = { scheme: 'file', pattern: '**/*.md' };
const COLUMN_CHECKS: unknown[] = ['M202', 'M203'];

export function registerQuickFixes(store: ModelStore): vscode.Disposable {
  return vscode.languages.registerCodeActionsProvider(MD_FILES, {
    provideCodeActions: (document, _range, { diagnostics }) => updateColumnsAction(store, document, diagnostics),
  }, { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] });
}

function updateColumnsAction(
  store: ModelStore, document: vscode.TextDocument, diagnostics: readonly vscode.Diagnostic[],
): vscode.CodeAction[] {
  const fixed = diagnostics.filter(({ source, code }) => source === 'd2-psql-model' && COLUMN_CHECKS.includes(code));
  const file = store.locate(document.uri);
  const relation = file?.model.relationAt(file.path.replace(/\.md$/, '.d2'));
  const edit = fixed.length > 0 && relation && updateColumns(file!.model, relation);
  if (!edit) return [];

  const action = new vscode.CodeAction('Update section "Sloupce" from the D2 file', vscode.CodeActionKind.QuickFix);
  action.diagnostics = fixed;
  action.isPreferred = true;
  action.edit = new vscode.WorkspaceEdit();
  action.edit.set(document.uri, [toTextEdit(document, edit)]);
  return [action];
}
