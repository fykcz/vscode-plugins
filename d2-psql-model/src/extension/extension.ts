import * as vscode from 'vscode';
import { registerCommands } from './commands';
import { ModelDiagnostics } from './diagnostics';
import { ModelStore } from './modelStore';
import { registerProviders } from './providers';
import { ModelTree } from './treeView';

/** The returned value is meant only for the integration tests. */
export async function activate(context: vscode.ExtensionContext): Promise<{ tree: ModelTree }> {
  const log = vscode.window.createOutputChannel('D2 PostgreSQL Model', { log: true });
  const store = new ModelStore(log);
  const tree = new ModelTree(store, context.extensionUri);
  context.subscriptions.push(log, tree, store, new ModelDiagnostics(store), registerProviders(store), registerCommands(store));
  await store.refresh();
  return { tree };
}
