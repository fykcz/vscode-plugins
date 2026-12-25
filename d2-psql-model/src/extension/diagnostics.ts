import * as vscode from 'vscode';
import { checkModel, parseCheckSettings, type Severity } from '../core/checks';
import type { ModelStore } from './modelStore';

const DELAY_MS = 300;

const SEVERITY: Record<Severity, vscode.DiagnosticSeverity> = {
  error: vscode.DiagnosticSeverity.Error,
  warning: vscode.DiagnosticSeverity.Warning,
  information: vscode.DiagnosticSeverity.Information,
};

/** Shows findings of all models in the Problems panel. */
export class ModelDiagnostics implements vscode.Disposable {
  private readonly collection = vscode.languages.createDiagnosticCollection('d2-psql-model');
  private readonly subscriptions: vscode.Disposable[];
  private timer: NodeJS.Timeout | undefined;

  constructor(private readonly store: ModelStore) {
    this.subscriptions = [
      this.collection,
      store.onDidChange(() => this.schedule()),
      vscode.workspace.onDidChangeConfiguration(event => {
        if (event.affectsConfiguration('d2PsqlModel.checks')) this.schedule();
      }),
    ];
  }

  dispose(): void {
    clearTimeout(this.timer);
    this.subscriptions.forEach(item => item.dispose());
  }

  private schedule(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.update(), DELAY_MS);
  }

  private update(): void {
    const files = new Map<string, { uri: vscode.Uri; diagnostics: vscode.Diagnostic[] }>();
    for (const { root, model } of this.store.models) {
      const settings = vscode.workspace.getConfiguration('d2PsqlModel', root).get('checks');
      for (const { path, span, message, severity, code } of checkModel(model, parseCheckSettings(settings))) {
        const uri = vscode.Uri.joinPath(root, path);
        const range = new vscode.Range(span.line, span.start, span.line, span.end);
        const diagnostic = new vscode.Diagnostic(range, message, SEVERITY[severity]);
        diagnostic.code = code;
        diagnostic.source = 'd2-psql-model';

        const key = uri.toString();
        const file = files.get(key) ?? { uri, diagnostics: [] };
        file.diagnostics.push(diagnostic);
        files.set(key, file);
      }
    }
    this.collection.clear();
    this.collection.set([...files.values()].map(({ uri, diagnostics }) => [uri, diagnostics]));
  }
}
