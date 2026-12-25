import * as vscode from 'vscode';
import { updateColumns, type LineEdit } from '../core/documentation';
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

function toTextEdit(document: vscode.TextDocument, { start, end, lines }: LineEdit): vscode.TextEdit {
  const eol = document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';
  const endOf = (line: number) => document.lineAt(line).range.end;
  // Counted from the end of the previous line, which works also at the end of the file and for no lines at all.
  const range = new vscode.Range(endOf(start - 1), endOf(Math.max(start, end) - 1));
  return new vscode.TextEdit(range, lines.map(line => eol + line).join(''));
}
