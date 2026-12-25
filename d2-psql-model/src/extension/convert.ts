import * as vscode from 'vscode';
import type { Span } from '../core/d2';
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
