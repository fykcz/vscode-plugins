import * as vscode from 'vscode';
import type { Model } from '../core/model';
import { relatedFiles } from '../core/navigation';
import { buildTree, type TreeNode, type TreeNodeKind } from '../core/tree';
import { OPEN_FILES } from './commands';
import { toRange, toUri } from './convert';
import type { ModelStore } from './modelStore';

const REFRESH_DELAY_MS = 300;

/** Built-in icons. VS Code has no leaf for the seed, which has its own files. */
const ICONS: Record<Exclude<TreeNodeKind, 'seed'> | 'model', string> = {
  model: 'root-folder',
  database: 'database',
  schema: 'symbol-namespace',
  diagrams: 'folder',
  diagram: 'type-hierarchy',
  table: 'table',
  view: 'eye',
  outgoing: 'arrow-right',
  incoming: 'arrow-left',
};

export interface Element {
  id: string;
  root: vscode.Uri;
  model: Model;
  /** Missing for the model itself, which is shown only when there are more models. */
  node?: TreeNode;
  parent?: Element;
  children: Element[];
}

/** The tree of all models in the side bar. */
export class ModelTree implements vscode.TreeDataProvider<Element>, vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;
  readonly view: vscode.TreeView<Element>;

  private elements: Element[] = [];
  private filter = '';
  private timer: NodeJS.Timeout | undefined;
  private readonly subscriptions: vscode.Disposable[];

  constructor(private readonly store: ModelStore, private readonly extensionUri: vscode.Uri) {
    this.view = vscode.window.createTreeView('d2PsqlModel.tree', { treeDataProvider: this, showCollapseAll: true });
    this.subscriptions = [
      this.changed,
      this.view,
      store.onDidChange(() => {
        clearTimeout(this.timer);
        this.timer = setTimeout(() => this.refresh(), REFRESH_DELAY_MS);
      }),
      vscode.window.onDidChangeActiveTextEditor(() => this.revealActiveEditor()),
      this.view.onDidChangeVisibility(() => this.revealActiveEditor()),
      vscode.commands.registerCommand('d2PsqlModel.tree.filter', (text?: string) =>
        typeof text === 'string' ? this.setFilter(text) : this.askForFilter()),
      vscode.commands.registerCommand('d2PsqlModel.tree.clearFilter', () => this.setFilter('')),
      vscode.commands.registerCommand('d2PsqlModel.tree.openDocumentation', (element: Element) => openDocumentation(element)),
      vscode.commands.registerCommand('d2PsqlModel.tree.openDiagrams', (element: Element) => openDiagrams(element)),
      vscode.commands.registerCommand('d2PsqlModel.tree.preview', ({ root, node }: Element) =>
        vscode.commands.executeCommand('d2PsqlModel.preview', { root, path: node?.item?.path })),
    ];
  }

  getChildren(element?: Element): Element[] {
    return element ? element.children : this.elements;
  }

  getParent(element: Element): Element | undefined {
    return element.parent;
  }

  getTreeItem({ id, root, model, node, children }: Element): vscode.TreeItem {
    const label = node?.label ?? vscode.workspace.asRelativePath(root);
    const item = new vscode.TreeItem(label, collapsibleState(node, children, this.filter !== ''));
    item.id = id;
    item.iconPath = this.icon(node);
    item.description = node?.description;
    item.tooltip = node?.tooltip;
    if (node?.location) {
      item.command = {
        title: 'Open',
        command: 'vscode.open',
        arguments: [toUri(root, node.location.path), { selection: toRange(node.location.span) }],
      };
    }
    if (node?.kind === 'schema' || node?.kind === 'database') item.contextValue = node.kind;
    if (node?.item) {
      // The context menu offers only what exists.
      const flags = [
        relatedFiles(model, node.item).documentation && 'documentation',
        'kind' in node.item && model.diagramsOf(node.item).length > 0 && 'diagrams',
      ];
      item.contextValue = [node.kind, ...flags.filter(Boolean)].join(' ');
    }
    return item;
  }

  private icon(node: TreeNode | undefined): vscode.TreeItem['iconPath'] {
    if (node?.kind === 'seed') {
      const file = (theme: string) => vscode.Uri.joinPath(this.extensionUri, 'media', `seed-${theme}.svg`);
      return { light: file('light'), dark: file('dark') };
    }
    return new vscode.ThemeIcon(node?.broken ? 'warning' : ICONS[node?.kind ?? 'model']);
  }

  dispose(): void {
    clearTimeout(this.timer);
    this.subscriptions.forEach(item => item.dispose());
  }

  private refresh(): void {
    const { models } = this.store;
    const trees = models.map(({ root, model }): Element => {
      // Another filter means other identifiers, otherwise VS Code would keep the branches collapsed.
      const top: Element = { id: `${this.filter}|${root.toString()}`, root, model, children: [] };
      const convert = (node: TreeNode, parent: Element): Element => {
        const element: Element = { id: `${top.id}|${node.id}`, root, model, node, parent, children: [] };
        element.children = node.children.map(child => convert(child, element));
        return element;
      };
      top.children = buildTree(model, this.filter).map(node => convert(node, top));
      return top;
    });

    if (trees.length === 1) {
      this.elements = trees[0]!.children;
      this.elements.forEach(element => { element.parent = undefined; });
    } else {
      this.elements = trees.filter(tree => tree.children.length > 0);
    }
    this.view.message = this.filter === '' ? undefined
      : `${this.elements.length > 0 ? 'Filter' : 'Nothing matches'}: ${this.filter}`;
    void vscode.commands.executeCommand('setContext', 'd2PsqlModel.hasModel', models.length > 0);
    void vscode.commands.executeCommand('setContext', 'd2PsqlModel.filtered', this.filter !== '');
    this.changed.fire();
    this.revealActiveEditor();
  }

  private setFilter(text: string): void {
    if (text.trim() === this.filter) return;
    this.filter = text.trim();
    this.refresh();
  }

  private askForFilter(): void {
    const previous = this.filter;
    const input = vscode.window.createInputBox();
    input.placeholder = 'Part of a table, view or diagram name';
    input.value = previous;
    let accepted = false;
    input.onDidChangeValue(text => this.setFilter(text));
    input.onDidAccept(() => {
      accepted = true;
      input.hide();
    });
    input.onDidHide(() => {
      if (!accepted) this.setFilter(previous);
      input.dispose();
    });
    input.show();
  }

  /** Selects the table or diagram of the active editor, for both the D2 file and its documentation. */
  private revealActiveEditor(): void {
    const uri = vscode.window.activeTextEditor?.document.uri;
    const file = uri && this.store.locate(uri);
    if (!file || !this.view.visible) return;
    const path = file.path.replace(/\.md$/, '.d2');
    const element = find(this.elements, e => e.model === file.model && e.node?.item?.path === path);
    if (!element || this.view.selection[0]?.id === element.id) return;
    // The tree may change while the element is being revealed; the next refresh reveals it again.
    this.view.reveal(element, { select: true, focus: false }).then(undefined, () => undefined);
  }
}

function collapsibleState(node: TreeNode | undefined, children: Element[], filtered: boolean): vscode.TreeItemCollapsibleState {
  if (children.length === 0) return vscode.TreeItemCollapsibleState.None;
  const isGroup = !node?.item;
  const expanded = isGroup && (filtered || !node || node.kind === 'database');
  return expanded ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed;
}

function find(elements: Element[], matches: (element: Element) => boolean): Element | undefined {
  for (const element of elements) {
    const found = matches(element) ? element : find(element.children, matches);
    if (found) return found;
  }
  return undefined;
}

async function openDocumentation({ root, model, node }: Element): Promise<void> {
  const documentation = node?.item && relatedFiles(model, node.item).documentation;
  if (documentation) await vscode.window.showTextDocument(toUri(root, documentation));
}

async function openDiagrams({ root, model, node }: Element): Promise<void> {
  if (!node?.item || !('kind' in node.item)) return;
  const uris = model.diagramsOf(node.item).map(diagram => toUri(root, diagram.path));
  await vscode.commands.executeCommand(OPEN_FILES, uris, `Diagrams – ${node.label}`);
}
