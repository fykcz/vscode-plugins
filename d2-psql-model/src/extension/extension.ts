import * as vscode from 'vscode';
import { registerCommands } from './commands';
import { registerCreation } from './creation';
import { registerDatabases } from './databases';
import { ModelDiagnostics } from './diagnostics';
import { registerDocumentationUpdates } from './documentationUpdates';
import { ModelStore } from './modelStore';
import { ModelPreview } from './preview';
import { registerProviders } from './providers';
import { registerQuickFixes } from './quickFixes';
import { registerRename } from './rename';
import { ModelTree } from './treeView';

/** The returned value is meant only for the integration tests. */
export async function activate(context: vscode.ExtensionContext): Promise<{ store: ModelStore; tree: ModelTree; preview: ModelPreview }> {
  const log = vscode.window.createOutputChannel('D2 PostgreSQL Model', { log: true });
  const store = new ModelStore(log);
  const tree = new ModelTree(store, context.extensionUri);
  const preview = new ModelPreview(store, context.extensionUri);
  context.subscriptions.push(log, tree, preview, store, new ModelDiagnostics(store), registerProviders(store), registerQuickFixes(store), registerDocumentationUpdates(store), registerCreation(store), registerDatabases(store), registerRename(store), registerCommands(store));
  await store.refresh();
  return { store, tree, preview };
}
