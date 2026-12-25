import * as vscode from 'vscode';
import { registerCommands } from './commands';
import { ModelDiagnostics } from './diagnostics';
import { ModelStore } from './modelStore';
import { registerProviders } from './providers';

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const log = vscode.window.createOutputChannel('D2 PostgreSQL Model', { log: true });
  const store = new ModelStore(log);
  context.subscriptions.push(log, store, new ModelDiagnostics(store), registerProviders(store), registerCommands(store));
  await store.refresh();
}
