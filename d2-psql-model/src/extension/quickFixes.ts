import * as vscode from 'vscode';
import type { CheckCode } from '../core/checks';
import { updateColumns, type LineEdit } from '../core/documentation';
import { createEdge } from '../core/edges';
import type { Relation } from '../core/model';
import { updateRelationships } from '../core/relationships';
import { toRange, toTextEdit } from './convert';
import type { LoadedModel, ModelStore } from './modelStore';

type Context = LoadedModel & { document: vscode.TextDocument; relation: Relation };

export function registerQuickFixes(store: ModelStore): vscode.Disposable {
  const register = (extension: string, fixes: (context: Context, diagnostics: vscode.Diagnostic[]) => vscode.CodeAction[]) =>
    vscode.languages.registerCodeActionsProvider({ scheme: 'file', pattern: `**/*.${extension}` }, {
      provideCodeActions: (document, _range, { diagnostics }) => {
        const own = diagnostics.filter(({ source }) => source === 'd2-psql-model');
        const file = own.length > 0 ? store.locate(document.uri) : undefined;
        const relation = file?.model.relationAt(file.path.replace(/\.md$/, '.d2'));
        return file && relation ? fixes({ ...file, document, relation }, own) : [];
      },
    }, { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] });
  return vscode.Disposable.from(register('md', documentationFixes), register('d2', definitionFixes));
}

function documentationFixes({ document, model, relation }: Context, diagnostics: vscode.Diagnostic[]): vscode.CodeAction[] {
  const fix = (section: string, codes: CheckCode[], update: () => LineEdit | undefined) => {
    const fixed = diagnostics.filter(({ code }) => codes.includes(code as CheckCode));
    const edit = fixed.length > 0 ? update() : undefined;
    return edit ? [createAction(document, `Update section "${section}" from the D2 file`, fixed, toTextEdit(document, edit))] : [];
  };
  return [
    ...fix('Sloupce', ['M202', 'M203'], () => updateColumns(model, relation)),
    ...fix('Vztahy', ['M204'], () => updateRelationships(model, relation)),
  ];
}

function definitionFixes({ document, model, relation }: Context, diagnostics: vscode.Diagnostic[]): vscode.CodeAction[] {
  return diagnostics.flatMap(diagnostic => {
    const row = relation.table?.rows.find(({ foreignKey }) => foreignKey && toRange(foreignKey.span).isEqual(diagnostic.range));
    const target = row?.foreignKey?.target;
    if (!row || !target) return [];
    if (diagnostic.code === 'M106' && row.foreignKey!.isMisspelled) {
      const separator = diagnostic.range.with({ end: toRange(target.table.span).start });
      // Quotes around the name belong behind the separator.
      const quote = document.getText(separator).endsWith('"') ? '"' : '';
      return [createAction(document, 'Write a semicolon after "foreign_key"', [diagnostic],
        vscode.TextEdit.replace(separator, `foreign_key; ${quote}`))];
    }
    const edit = diagnostic.code === 'M104' ? createEdge(model, relation, row) : undefined;
    return edit ? [createAction(document, `Add edge to "${target.table.text}"`, [diagnostic], toTextEdit(document, edit))] : [];
  });
}

function createAction(
  document: vscode.TextDocument, title: string, diagnostics: vscode.Diagnostic[], edit: vscode.TextEdit,
): vscode.CodeAction {
  const action = new vscode.CodeAction(title, vscode.CodeActionKind.QuickFix);
  action.diagnostics = diagnostics;
  action.isPreferred = true;
  action.edit = new vscode.WorkspaceEdit();
  action.edit.set(document.uri, [edit]);
  return action;
}
