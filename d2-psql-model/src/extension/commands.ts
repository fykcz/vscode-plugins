import { basename } from 'node:path';
import * as vscode from 'vscode';
import { counterpart, relationLocation } from '../core/navigation';
import { toRange, toUri } from './convert';
import type { ModelStore } from './modelStore';

/** Internal command of CodeLens: opens the only file, or lets the user pick one. */
export const OPEN_FILES = 'd2PsqlModel.openFiles';

export function registerCommands(store: ModelStore): vscode.Disposable {
  return vscode.Disposable.from(
    vscode.commands.registerCommand('d2PsqlModel.goToTable', () => goToTable(store)),
    vscode.commands.registerCommand('d2PsqlModel.switchDocumentation', () => switchDocumentation(store)),
    vscode.commands.registerCommand(OPEN_FILES, openFiles),
  );
}

async function goToTable(store: ModelStore): Promise<void> {
  const items = store.models.flatMap(({ root, model }) => model.relations.map(relation => {
    const schema = `${relation.database}/${relation.schema}`;
    return {
      label: relation.name,
      description: store.models.length > 1 ? `${schema} (${vscode.workspace.asRelativePath(root)})` : schema,
      detail: relation.table?.description?.text,
      iconPath: new vscode.ThemeIcon(relation.kind === 'view' ? 'eye' : 'table'),
      root,
      location: relationLocation(relation),
    };
  }));
  items.sort((a, b) => a.label.localeCompare(b.label) || a.description.localeCompare(b.description));

  const picked = await vscode.window.showQuickPick(items, {
    placeHolder: 'Table or view name, or a part of its description',
    matchOnDescription: true,
    matchOnDetail: true,
  });
  if (!picked) return;
  await vscode.window.showTextDocument(toUri(picked.root, picked.location.path), {
    selection: toRange(picked.location.span),
  });
}

async function switchDocumentation(store: ModelStore): Promise<void> {
  const uri = vscode.window.activeTextEditor?.document.uri;
  const file = uri && store.locate(uri);
  const target = file && counterpart(file.path);
  if (!target) {
    void vscode.window.showInformationMessage('Open a table, view or diagram of a D2 model first.');
  } else if (!file.model.has(target)) {
    void vscode.window.showWarningMessage(`File "${basename(target)}" does not exist.`);
  } else {
    await vscode.window.showTextDocument(toUri(file.root, target));
  }
}

async function openFiles(uris: vscode.Uri[], placeHolder: string): Promise<void> {
  const items = uris.map(uri => ({ label: basename(uri.path), description: vscode.workspace.asRelativePath(uri), uri }));
  const picked = items.length > 1 ? await vscode.window.showQuickPick(items, { placeHolder }) : items[0];
  if (picked) await vscode.window.showTextDocument(picked.uri);
}
