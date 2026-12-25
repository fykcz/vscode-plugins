import { basename } from 'node:path';
import * as vscode from 'vscode';
import type { Model } from '../core/model';
import { counterpart, diagramLocation, relationLocation, type Location } from '../core/navigation';
import { toRange, toUri } from './convert';
import type { ModelStore } from './modelStore';

/** Internal command of CodeLens: opens the only file, or lets the user pick one. */
export const OPEN_FILES = 'd2PsqlModel.openFiles';

export function registerCommands(store: ModelStore): vscode.Disposable {
  return vscode.Disposable.from(
    vscode.commands.registerCommand('d2PsqlModel.goToTable', () =>
      goTo(store, 'Table or view name, or a part of its description', model => model.relations.map(relation => ({
        ...relation,
        icon: relation.kind === 'view' ? 'eye' : 'table',
        detail: relation.table?.description?.text,
        location: relationLocation(relation),
      })))),
    vscode.commands.registerCommand('d2PsqlModel.goToDiagram', () =>
      goTo(store, 'Diagram name', model => model.diagrams.map(diagram => ({
        ...diagram,
        icon: 'type-hierarchy',
        location: diagramLocation(diagram),
      })))),
    vscode.commands.registerCommand('d2PsqlModel.switchDocumentation', () => switchDocumentation(store)),
    vscode.commands.registerCommand(OPEN_FILES, openFiles),
  );
}

interface Choice {
  name: string;
  database: string;
  schema: string;
  icon: string;
  detail?: string;
  location: Location;
}

async function goTo(store: ModelStore, placeHolder: string, choices: (model: Model) => Choice[]): Promise<void> {
  const items = store.models.flatMap(({ root, model }) => choices(model).map(choice => {
    const schema = `${choice.database}/${choice.schema}`;
    return {
      label: choice.name,
      description: store.models.length > 1 ? `${schema} (${vscode.workspace.asRelativePath(root)})` : schema,
      detail: choice.detail,
      iconPath: new vscode.ThemeIcon(choice.icon),
      root,
      location: choice.location,
    };
  }));
  items.sort((a, b) => a.label.localeCompare(b.label) || a.description.localeCompare(b.description));

  const picked = await vscode.window.showQuickPick(items, {
    placeHolder,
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
