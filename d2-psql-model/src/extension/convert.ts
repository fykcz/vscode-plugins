import * as vscode from 'vscode';
import type { Span } from '../core/d2';
import type { LineEdit } from '../core/documentation';
import type { Location } from '../core/navigation';

export function toRange({ line, start, end }: Span): vscode.Range {
  return new vscode.Range(line, start, line, end);
}

export function toUri(root: vscode.Uri, path: string): vscode.Uri {
  return vscode.Uri.joinPath(root, path);
}

export function toLocation(root: vscode.Uri, { path, span }: Location): vscode.Location {
  return new vscode.Location(toUri(root, path), toRange(span));
}

export function toTextEdit(document: vscode.TextDocument, { start, end, lines }: LineEdit): vscode.TextEdit {
  const eol = document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';
  const endOf = (line: number) => document.lineAt(line).range.end;
  // Counted from the end of the previous line, which works also at the end of the file and for no lines at all.
  const range = new vscode.Range(endOf(start - 1), endOf(Math.max(start, end) - 1));
  return new vscode.TextEdit(range, lines.map(line => eol + line).join(''));
}
