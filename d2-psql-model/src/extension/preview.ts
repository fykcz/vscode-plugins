import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import { relationLocation } from '../core/navigation';
import { diagramSource, markTables, neighborhoodSource, type PreviewSource } from '../core/preview';
import { toRange, toUri } from './convert';
import { renderSvg } from './d2';
import type { LoadedModel, ModelStore } from './modelStore';

const REFRESH_DELAY_MS = 500;

/** A diagram, or a table whose neighborhood is shown. */
interface Target {
  root: vscode.Uri;
  path: string;
}

type Message =
  | { type: 'ready' }
  | { type: 'back' }
  | { type: 'show' | 'open'; table: string }
  | { type: 'rendered'; tables: number };

type Content =
  | { type: 'picture'; key: string; title: string; canGoBack: boolean; svg: string }
  | { type: 'error'; message: string };

/** The panel with a picture of a diagram or of the neighborhood of a table. */
export class ModelPreview implements vscode.Disposable {
  private panel: vscode.WebviewPanel | undefined;
  private readonly history: Target[] = [];
  private source: (PreviewSource & { root: vscode.Uri }) | undefined;
  /** The last message with a picture or an error, sent again when the page is ready. */
  private content: Content | undefined;
  private rendering: AbortController | undefined;
  private timer: NodeJS.Timeout | undefined;
  private readonly subscriptions: vscode.Disposable[];

  /** Read only by the integration tests. */
  readonly state = { title: '', error: '', clickableTables: 0 };

  constructor(private readonly store: ModelStore, private readonly extensionUri: vscode.Uri) {
    this.subscriptions = [
      store.onDidChange(() => {
        clearTimeout(this.timer);
        this.timer = setTimeout(() => void this.render(false), REFRESH_DELAY_MS);
      }),
      vscode.workspace.onDidChangeConfiguration(event => {
        if (event.affectsConfiguration('d2PsqlModel.d2Path')) void this.render(true);
      }),
      vscode.commands.registerCommand('d2PsqlModel.preview', (target?: Target | vscode.Uri) => this.openFor(target)),
    ];
  }

  dispose(): void {
    this.close();
    this.panel?.dispose();
    this.subscriptions.forEach(item => item.dispose());
  }

  /** Handles a message from the page. */
  async receive(message: Message): Promise<void> {
    switch (message.type) {
      case 'ready':
        if (this.content) void this.panel?.webview.postMessage(this.content);
        return;
      case 'rendered':
        this.state.clickableTables = message.tables;
        return;
      case 'back':
        if (this.history.length > 1) this.history.pop();
        return this.render(true);
      case 'show': {
        const relation = this.source?.relations.get(message.table);
        if (relation) await this.show({ root: this.source!.root, path: relation.path });
        return;
      }
      case 'open': {
        const relation = this.source?.relations.get(message.table);
        if (relation) await this.openDefinition(this.source!.root, relationLocation(relation));
      }
    }
  }

  /** The button in the editor title passes the address of the file, the command palette passes nothing. */
  private async openFor(target?: Target | vscode.Uri): Promise<void> {
    const uri = target instanceof vscode.Uri ? target
      : target ? toUri(target.root, target.path)
      : vscode.window.activeTextEditor?.document.uri;
    const file = uri && this.store.locate(uri);
    const path = file?.path.replace(/\.md$/, '.d2');
    if (!file || !createSource(file, path!)) {
      void vscode.window.showInformationMessage('Open a table, view or diagram of a D2 model first.');
      return;
    }
    this.history.length = 0;
    if (this.panel) this.panel.reveal(undefined, true);
    else this.createPanel();
    await this.show({ root: file.root, path: path! });
  }

  private async show(target: Target): Promise<void> {
    const current = this.history.at(-1);
    if (current?.path === target.path && current.root.toString() === target.root.toString()) return;
    this.history.push(target);
    await this.render(true);
  }

  private async render(force: boolean): Promise<void> {
    const target = this.history.at(-1);
    if (!this.panel || !target) return;
    const file = this.store.models.find(item => item.root.toString() === target.root.toString());
    const source = file && createSource(file, target.path);
    if (!source) {
      this.rendering?.abort();
      this.send({ type: 'error', message: `"${target.path}" does not exist any more.` });
      this.source = undefined;
      return;
    }
    if (!force && this.source && sameFiles(this.source, source)) return;

    this.rendering?.abort();
    const rendering = this.rendering = new AbortController();
    this.source = { ...source, root: target.root };
    this.panel.title = source.title;
    this.state.title = source.title;
    void this.panel.webview.postMessage({ type: 'busy' });
    try {
      const d2Path = vscode.workspace.getConfiguration('d2PsqlModel').get<string>('d2Path')?.trim() || 'd2';
      const svg = await renderSvg(d2Path, source, rendering.signal);
      if (rendering.signal.aborted) return;
      const key = `${target.root.toString()}|${target.path}`;
      this.send({
        type: 'picture',
        key,
        title: source.title,
        canGoBack: this.history.length > 1,
        svg: markTables(svg, new Set(source.relations.keys())),
      });
    } catch (error) {
      if (!rendering.signal.aborted) {
        this.send({ type: 'error', message: error instanceof Error ? error.message : String(error) });
      }
    }
  }

  private send(content: Content): void {
    this.content = content;
    this.state.error = content.type === 'error' ? content.message : '';
    void this.panel?.webview.postMessage(content);
  }

  private createPanel(): void {
    const media = vscode.Uri.joinPath(this.extensionUri, 'media');
    const column = vscode.window.activeTextEditor ? vscode.ViewColumn.Beside : vscode.ViewColumn.Active;
    const panel = vscode.window.createWebviewPanel('d2PsqlModel.preview', 'D2 Model', { viewColumn: column, preserveFocus: true }, {
      enableScripts: true,
      localResourceRoots: [media],
      retainContextWhenHidden: true,
    });
    this.panel = panel;
    panel.iconPath = vscode.Uri.joinPath(media, 'icon.png');
    panel.webview.onDidReceiveMessage((message: Message) => this.receive(message));
    panel.onDidDispose(() => {
      this.panel = undefined;
      this.close();
    });
    panel.webview.html = page(panel.webview, media);
  }

  private close(): void {
    clearTimeout(this.timer);
    this.rendering?.abort();
    this.history.length = 0;
    this.source = undefined;
    this.content = undefined;
  }

  /** Opens the file next to the preview, in the column where the user already edits, if there is one. */
  private async openDefinition(root: vscode.Uri, { path, span }: ReturnType<typeof relationLocation>): Promise<void> {
    const column = vscode.window.visibleTextEditors.find(editor =>
      editor.viewColumn !== undefined && editor.viewColumn !== this.panel?.viewColumn)?.viewColumn;
    await vscode.window.showTextDocument(toUri(root, path), {
      viewColumn: column ?? vscode.ViewColumn.Beside,
      selection: toRange(span),
    });
  }
}

function createSource({ model }: LoadedModel, path: string): PreviewSource | undefined {
  const relation = model.relationAt(path);
  if (relation) return neighborhoodSource(model, relation);
  const diagram = model.diagrams.find(item => item.path === path);
  return diagram && diagramSource(model, diagram);
}

function sameFiles(a: PreviewSource, b: PreviewSource): boolean {
  return a.entry === b.entry && a.files.size === b.files.size
    && [...a.files].every(([path, text]) => b.files.get(path) === text);
}

function page(webview: vscode.Webview, media: vscode.Uri): string {
  const nonce = randomBytes(16).toString('hex');
  const uri = (name: string) => webview.asWebviewUri(vscode.Uri.joinPath(media, name)).toString();
  // The picture has inline styles and embedded fonts; scripts are limited to our own file.
  const policy = `default-src 'none'; img-src data:; font-src data:; `
    + `style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}'`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="${policy}">
  <link rel="stylesheet" href="${uri('preview.css')}">
</head>
<body>
  <header>
    <button id="back" title="Back" disabled>←</button>
    <span id="title"></span>
    <span id="status"></span>
    <button id="out" title="Zoom out">−</button>
    <button id="fit" title="Fit to window">Fit</button>
    <button id="in" title="Zoom in">+</button>
  </header>
  <pre id="error" hidden></pre>
  <main id="picture"></main>
  <script nonce="${nonce}" src="${uri('preview.js')}"></script>
</body>
</html>`;
}
