import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import * as vscode from 'vscode';
import { planDatabaseRename } from '../../src/core/databases';
import { applyCreation } from '../../src/extension/creation';
import { applySchema } from '../../src/extension/databases';
import { createEdit } from '../../src/extension/rename';
import type { ModelStore } from '../../src/extension/modelStore';
import type { ModelPreview } from '../../src/extension/preview';
import type { Element, ModelTree } from '../../src/extension/treeView';

const workspace = vscode.workspace.workspaceFolders![0]!.uri.fsPath;
const root = join(workspace, 'docs', 'model');
const PRODUCT = 'ShopDB/public/tables/product.d2';
const INVOICE = 'ShopDB/public/tables/invoice.d2';
const file = (path: string) => join(root, path);
const activePath = () => vscode.window.activeTextEditor?.document.uri.path ?? '';

/** Runs a language feature at the first occurrence of the text. */
async function at<T>(command: string, path: string, text: string): Promise<T> {
  const document = await vscode.workspace.openTextDocument(file(path));
  const offset = document.getText().indexOf(text);
  assert.ok(offset >= 0, text);
  return vscode.commands.executeCommand<T>(command, document.uri, document.positionAt(offset + 1));
}

/** Findings of the extension as `CODE file:line`. */
function findings(): string[] {
  return vscode.languages.getDiagnostics().flatMap(([uri, diagnostics]) => diagnostics
    .filter(d => d.source === 'd2-psql-model')
    .map(d => `${String(d.code)} ${uri.path.split('/').at(-1)}:${d.range.start.line + 1}`)).sort();
}

async function expectFindings(...expected: string[]): Promise<void> {
  await waitFor(() => JSON.stringify(findings()) === JSON.stringify(expected));
  assert.deepEqual(findings(), expected);
}

async function waitFor(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (!condition() && Date.now() < deadline) await pause(50);
}

/** Windows refuses to rename a directory while any program is reading from it, so it is tried repeatedly. */
async function rename(from: string, to: string): Promise<void> {
  let error: unknown;
  await waitFor(() => {
    try {
      renameSync(from, to);
      error = undefined;
      return true;
    } catch (e) {
      error = e;
      return false;
    }
  });
  if (error) throw error;
}

/** Not synchronous, because the extension in the same process may still be reading the directory. */
const remove = (path: string) => rm(path, { recursive: true, maxRetries: 20, retryDelay: 50 });

const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function replaceOnDisk(path: string, from: string, to: string): () => void {
  const original = readFileSync(file(path), 'utf8');
  assert.ok(original.includes(from));
  writeFileSync(file(path), original.replace(from, to));
  return () => writeFileSync(file(path), original);
}

async function configure(key: string, value: unknown): Promise<void> {
  await vscode.workspace.getConfiguration('d2PsqlModel').update(key, value, vscode.ConfigurationTarget.Workspace);
}

/** VS Code itself changes links after a Markdown file is renamed when the user turns it on. */
async function updateLinksInMarkdown(value: 'always' | undefined): Promise<void> {
  const configuration = vscode.workspace.getConfiguration('markdown');
  await configuration.update('updateLinksOnFileMove.enabled', value, vscode.ConfigurationTarget.Workspace);
  // The validation makes VS Code remember links of all files.
  await configuration.update('validate.enabled', value && true, vscode.ConfigurationTarget.Workspace);
  if (!value) return;
  const [path] = await vscode.workspace.findFiles('**/public/tables/product.md');
  await vscode.window.showTextDocument(path!);
  await pause(3000);
}

type Tests = Record<string, () => Promise<void>>;

const navigation: Tests = {
  async 'the made-up model has no findings'() {
    await pause(1000);
    await expectFindings();
  },

  async 'definition'() {
    const [link] = await at<vscode.LocationLink[]>('vscode.executeDefinitionProvider', INVOICE, 'customer.id');
    assert.ok(link!.targetUri.path.endsWith('/tables/customer.d2'));
    const customer = await vscode.workspace.openTextDocument(link!.targetUri);
    assert.equal(customer.getText(link!.targetRange), 'id');
  },

  async 'references'() {
    const list = await at<vscode.Location[]>('vscode.executeReferenceProvider', INVOICE, 'customer: customer_id');
    const names = list.map(location => location.uri.path.split('/').at(-1));
    for (const name of ['event_log.d2', 'customer_vip.d2', 'Invoicing.d2']) assert.ok(names.includes(name), name);
  },

  async 'hover'() {
    const [hover] = await at<vscode.Hover[]>('vscode.executeHoverProvider', INVOICE, 'customer: customer_id');
    const { value } = hover!.contents[0] as vscode.MarkdownString;
    assert.match(value, /Odběratel zboží/);
    assert.match(value, /\[Documentation\]\(file:.*customer\.md\)/);
  },

  async 'code lens'() {
    const uri = vscode.Uri.file(file('ShopDB/public/tables/customer.d2'));
    await vscode.window.showTextDocument(uri);
    const list = await vscode.commands.executeCommand<vscode.CodeLens[]>('vscode.executeCodeLensProvider', uri, 10);
    assert.deepEqual(list.map(lens => lens.command?.title),
      ['Documentation', 'Diagrams (2)', 'Referenced by (4)', 'JSON schemas']);
    const { command, arguments: args } = list[0]!.command!;
    await vscode.commands.executeCommand(command, ...args!);
    assert.ok(activePath().endsWith('/tables/customer.md'));
    const references = list[2]!.command!;
    await vscode.window.showTextDocument(uri);
    await vscode.commands.executeCommand(references.command, ...references.arguments!);
  },

  async 'switching between D2 and documentation'() {
    await vscode.window.showTextDocument(vscode.Uri.file(file(INVOICE)));
    await vscode.commands.executeCommand('d2PsqlModel.switchDocumentation');
    assert.ok(activePath().endsWith('/tables/invoice.md'));
    await vscode.commands.executeCommand('d2PsqlModel.switchDocumentation');
    assert.ok(activePath().endsWith('/tables/invoice.d2'));
  },

  async 'go to table'() {
    const command = vscode.commands.executeCommand('d2PsqlModel.goToTable');
    await pause(500);
    await vscode.commands.executeCommand('workbench.action.acceptSelectedQuickOpenItem');
    await command;
    assert.ok(activePath().endsWith('/tables/catalog_item.d2'));
  },

  async 'completion'() {
    const document = await vscode.workspace.openTextDocument(file('ShopDB/public/tables/product.d2'));
    const edit = new vscode.WorkspaceEdit();
    edit.insert(document.uri, document.lineAt(document.lineCount - 1).range.end, '\nproduct <-> cat');
    await vscode.workspace.applyEdit(edit);
    const end = document.lineAt(document.lineCount - 1).range.end;
    const list = await vscode.commands.executeCommand<vscode.CompletionList>(
      'vscode.executeCompletionItemProvider', document.uri, end);
    const item = list.items.find(({ label }) => typeof label === 'object' && label.label === 'catalog_item');
    assert.ok(item);
    const { inserting } = item.range as { inserting: vscode.Range };
    assert.equal(document.getText(inserting), 'cat');
    await vscode.window.showTextDocument(document);
    await vscode.commands.executeCommand('workbench.action.files.revert');
  },

  async 'outline'() {
    const uri = vscode.Uri.file(file(INVOICE));
    const symbols = await vscode.commands.executeCommand<vscode.DocumentSymbol[]>('vscode.executeDocumentSymbolProvider', uri);
    assert.deepEqual(symbols.map(symbol => symbol.name), ['invoice', '→ customer', '→ customer', '→ invoice', '→ document']);
    assert.equal(symbols[0]!.children.length, 13);
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  },

};

let store: ModelStore;
let tree: ModelTree;
let preview: ModelPreview;
const labels = (elements: Element[]) => elements.map(element => tree.getTreeItem(element).label);

/** Finds an element by the labels on the way to it. */
function element(...path: string[]): Element {
  let found: Element | undefined;
  for (const label of path) {
    found = tree.getChildren(found).find(child => tree.getTreeItem(child).label === label);
    assert.ok(found, label);
  }
  return found!;
}

/** The view can be opened only after it appears, which happens when a model is loaded. */
async function showTree(): Promise<void> {
  await waitFor(() => tree.getChildren().length > 0);
  for (let attempt = 0; attempt < 10 && !tree.view.visible; attempt++) {
    await vscode.commands.executeCommand('workbench.view.extension.d2PsqlModel');
    await pause(300);
  }
  assert.ok(tree.view.visible);
}

const treeTests: Tests = {
  async 'structure'() {
    await showTree();
    assert.deepEqual(labels(tree.getChildren()), ['LogDB', 'ShopDB']);
    assert.deepEqual(labels(tree.getChildren(element('ShopDB', 'public', 'diagrams'))), ['Invoicing', 'Stock']);
  },

  async 'follows the active editor'() {
    const selected = () => tree.view.selection.map(item => item.node?.label).join();
    for (const [path, label] of [[INVOICE, 'invoice'], ['ShopDB/public/diagrams/Stock.md', 'Stock']] as const) {
      await vscode.window.showTextDocument(vscode.Uri.file(file(path)));
      await waitFor(() => selected() === label);
      assert.equal(selected(), label);
    }
  },

  async 'click on an edge opens the other table'() {
    const { command, arguments: args } = tree.getTreeItem(element('ShopDB', 'public', 'invoice', 'documents/document')).command!;
    await vscode.commands.executeCommand(command, ...args!);
    await waitFor(() => activePath().endsWith('/document.d2'));
    assert.ok(activePath().endsWith('/documents/tables/document.d2'));
  },

  async 'click on a seed opens its file'() {
    const { command, arguments: args } = tree.getTreeItem(
      element('ShopDB', 'public', 'customer_status', 'customer_status.json')).command!;
    await vscode.commands.executeCommand(command, ...args!);
    await waitFor(() => activePath().endsWith('/seeds/customer_status.json'));
    assert.ok(activePath().endsWith('/seeds/customer_status.json'));
  },

  async 'context menu'() {
    const context = (...path: string[]) => tree.getTreeItem(element(...path)).contextValue;
    assert.equal(context('ShopDB', 'public', 'invoice'), 'table documentation diagrams');
    assert.equal(context('ShopDB', 'public', 'catalog_item'), 'table documentation');
    assert.equal(context('ShopDB', 'public', 'diagrams', 'Stock'), 'diagram documentation');
    assert.equal(context('ShopDB'), 'database');
    assert.equal(context('ShopDB', 'public'), 'schema');
    assert.equal(context('ShopDB', 'public', 'diagrams'), undefined);
    await vscode.commands.executeCommand('d2PsqlModel.tree.openDiagrams', element('ShopDB', 'public', 'invoice'));
    assert.ok(activePath().endsWith('/diagrams/Invoicing.d2'));
    await vscode.commands.executeCommand('d2PsqlModel.tree.openDocumentation', element('ShopDB', 'public', 'invoice'));
    assert.ok(activePath().endsWith('/tables/invoice.md'));
  },

  async 'leaving the questions creates and renames nothing'() {
    const before = store.models[0]!.model.paths().length;
    for (const [command, ...path] of [
      ['d2PsqlModel.newTable', 'ShopDB', 'public'], ['d2PsqlModel.newView', 'ShopDB', 'public'],
      ['d2PsqlModel.newSchema', 'ShopDB'], ['d2PsqlModel.newDatabase', 'ShopDB'], ['d2PsqlModel.newDatabase'],
      ['d2PsqlModel.tree.rename', 'ShopDB'],
    ] as [string, ...string[]][]) {
      let isFinished = false;
      const running = vscode.commands.executeCommand(command, ...(path.length > 0 ? [element(...path)] : [])).then(() => { isFinished = true; });
      await pause(500);
      assert.equal(isFinished, false, 'The command should wait for the name');
      await vscode.commands.executeCommand('workbench.action.closeQuickOpen');
      await running;
    }
    assert.equal(store.models[0]!.model.paths().length, before);
  },

  async 'filter'() {
    await vscode.commands.executeCommand('d2PsqlModel.tree.filter', 'STOCK');
    assert.deepEqual(labels(tree.getChildren()), ['ShopDB']);
    assert.deepEqual(labels(tree.getChildren(element('ShopDB', 'public'))), ['diagrams', 'stock', 'stock_reservation']);
    assert.equal(tree.view.message, 'Filter: STOCK');
    await vscode.commands.executeCommand('d2PsqlModel.tree.filter', 'nothing like this');
    assert.deepEqual(tree.getChildren(), []);
    await vscode.commands.executeCommand('d2PsqlModel.tree.clearFilter');
    assert.equal(tree.view.message, undefined);
    assert.equal(tree.getChildren().length, 2);
  },

  async 'updates after a change'() {
    const added = file('ShopDB/public/tables/zebra.d2');
    const isShown = () => labels(tree.getChildren(element('ShopDB', 'public'))).includes('zebra');
    writeFileSync(added, '...@../../../common/header\n\nzebra: {\n  shape: sql_table\n}\n');
    await waitFor(isShown);
    assert.ok(isShown());
    rmSync(added);
    await waitFor(() => !isShown());
    assert.ok(!isShown());
  },

  async 'go to diagram'() {
    const command = vscode.commands.executeCommand('d2PsqlModel.goToDiagram');
    await pause(500);
    await vscode.commands.executeCommand('workbench.action.acceptSelectedQuickOpenItem');
    await command;
    assert.ok(activePath().endsWith('/diagrams/Events.d2'));
  },
};

/** Waits for a picture drawn by the real `d2`, which must be installed. */
async function expectPicture(title: string, tables: number): Promise<void> {
  await waitFor(() => (preview.state.title === title && preview.state.clickableTables === tables) || preview.state.error !== '');
  assert.deepEqual({ ...preview.state }, { title, error: '', clickableTables: tables });
}

const previewTests: Tests = {
  async 'diagram, neighborhood and back'() {
    await vscode.window.showTextDocument(vscode.Uri.file(file('ShopDB/public/diagrams/Invoicing.d2')));
    await vscode.commands.executeCommand('d2PsqlModel.preview');
    await expectPicture('Invoicing', 9);
    await preview.receive({ type: 'show', table: 'stock' });
    await expectPicture('stock – neighborhood', 4);
    await preview.receive({ type: 'back' });
    await expectPicture('Invoicing', 9);
  },

  async 'button in the editor title and context menu of the tree'() {
    // VS Code passes the address of the file and the editor group to buttons in the title.
    const uri = vscode.Uri.file(file('ShopDB/public/diagrams/Stock.d2'));
    await vscode.commands.executeCommand('d2PsqlModel.preview', uri, { groupId: 0, editorIndex: 0 });
    await expectPicture('Stock', 6);
    await waitFor(() => tree.getChildren().length > 0);
    await vscode.commands.executeCommand('d2PsqlModel.tree.preview', element('ShopDB', 'public', 'stock'));
    await expectPicture('stock – neighborhood', 4);
    await vscode.commands.executeCommand('d2PsqlModel.tree.preview', element('ShopDB', 'public', 'diagrams', 'Invoicing'));
    await expectPicture('Invoicing', 9);
  },

  async 'opening the definition keeps the preview'() {
    await preview.receive({ type: 'open', table: 'document' });
    assert.ok(activePath().endsWith('/documents/tables/document.d2'));
    assert.equal(preview.state.title, 'Invoicing');
  },

  async 'unsaved changes are drawn'() {
    const document = await vscode.workspace.openTextDocument(file('ShopDB/public/diagrams/Invoicing.d2'));
    const line = document.getText().split(/\r?\n/).findIndex(text => text.includes('placeholders'));
    const edit = new vscode.WorkspaceEdit();
    edit.insert(document.uri, new vscode.Position(line, 0), '...@../tables/product\n');
    await vscode.workspace.applyEdit(edit);
    await expectPicture('Invoicing', 10);
  },

  async 'an error of d2 is shown'() {
    const document = await vscode.workspace.openTextDocument(file('ShopDB/public/diagrams/Invoicing.d2'));
    const edit = new vscode.WorkspaceEdit();
    edit.insert(document.uri, new vscode.Position(0, 0), 'x: {\n');
    await vscode.workspace.applyEdit(edit);
    await waitFor(() => preview.state.error !== '');
    assert.match(preview.state.error, /Invoicing\.d2/);
    await vscode.window.showTextDocument(document);
    await vscode.commands.executeCommand('workbench.action.files.revert');
    await waitFor(() => preview.state.error === '');
    await expectPicture('Invoicing', 9);
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  },
};

/** Checks of any model that is expected to have no findings; the output does not contain its names. */
const external: Tests = {
  async 'no findings, complete tree, working code lens and hover'() {
    await showTree();
    await pause(1000);
    assert.equal(findings().length, 0);

    const all: Element[] = [];
    const collect = (elements: Element[]) => elements.forEach(item => {
      all.push(item);
      collect(tree.getChildren(item));
    });
    collect(tree.getChildren());
    const ofKind = (...kinds: string[]) => all.filter(item => kinds.includes(item.node?.kind ?? ''));
    const relations = ofKind('table', 'view');
    console.log(`  tree: ${relations.length} tables and views, ${ofKind('diagram').length} diagrams, `
      + `${ofKind('outgoing').length} outgoing and ${ofKind('incoming').length} incoming edges, ${ofKind('seed').length} seeds`);
    assert.equal(new Set(all.map(item => item.id)).size, all.length);
    assert.ok(all.every(item => !item.node?.broken));

    for (const { root: modelRoot, node } of relations.slice(0, 20)) {
      const uri = vscode.Uri.joinPath(modelRoot, node!.location!.path);
      const document = await vscode.workspace.openTextDocument(uri);
      const lenses = await vscode.commands.executeCommand<vscode.CodeLens[]>('vscode.executeCodeLensProvider', uri);
      assert.ok(lenses.length > 0);
      const position = document.positionAt(document.getText().indexOf(`${node!.label}: {`) + 1);
      assert.ok((await vscode.commands.executeCommand<vscode.Hover[]>('vscode.executeHoverProvider', uri, position)).length > 0);
    }
  },
};

/** VS Code tries to rename a locked directory repeatedly, which is slow, so this group runs only on request. */
const locked: Tests = {
  async 'discarded preview changes nothing, a directory in use is moved, a locked file is reported'() {
    await waitFor(() => tree.getChildren().length > 0);
    const rename = async (action: string) => {
      const running = vscode.commands.executeCommand('d2PsqlModel.tree.rename', element('LogDB'), 'OtherDB');
      running.then(undefined, () => undefined);
      await pause(1500);
      await vscode.commands.executeCommand(action);
      await running;
    };
    await rename('refactorPreview.discard');
    assert.ok(!existsSync(file('OtherDB')));
    assert.match(readFileSync(file('LogDB/public/README.md'), 'utf8'), /LogDB/);

    const files = () => readdirSync(file('LogDB'), { recursive: true, encoding: 'utf8' }).filter(path => /\.\w+$/.test(path)).sort();
    writeFileSync(file('LogDB/public/used.txt'), '');
    const original = files();
    const locker = spawn('powershell', ['-NoProfile', '-Command',
      "$f = [IO.File]::Open($env:LOCKED, 'Open', 'Read', 'None'); 'locked'; Start-Sleep 300"],
    { env: { ...process.env, LOCKED: file('LogDB/public/used.txt') }, stdio: ['ignore', 'pipe', 'ignore'] });
    await once(locker.stdout, 'data');
    await assert.rejects(rename('refactorPreview.apply'), /could not be renamed/);
    assert.deepEqual(files(), original, 'Files moved before the failure are returned');
    assert.ok(!existsSync(file('OtherDB')));
    locker.kill();
    await once(locker, 'exit');

    // The working directory of a running program cannot be renamed in Windows, its files can be moved.
    const program = spawn(process.env.ComSpec ?? 'cmd', ['/c', 'pause'], { cwd: file('LogDB/public'), stdio: ['pipe', 'ignore', 'ignore'] });
    await once(program, 'spawn');
    await rename('refactorPreview.apply');
    assert.deepEqual(files(), []);
    assert.deepEqual(readdirSync(file('OtherDB'), { recursive: true, encoding: 'utf8' }).filter(path => /\.\w+$/.test(path)).sort(), original);
    program.kill();
  },
};

/** A separate group, because VS Code watches directories of the model while it validates links. */
const renaming: Tests = {
  async 'rename a table there and back'() {
    const snapshot = () => Object.fromEntries(readdirSync(root, { recursive: true, encoding: 'utf8' })
      .filter(path => /\.\w+$/.test(path)).sort().map(path => [path, readFileSync(file(path), 'utf8')]));
    const original = snapshot();
    const confirm = async (from: string, to: string, updateLinks: 'always' | undefined) => {
      await waitFor(() => tree.getChildren().length > 0 && !!store.models[0]!.model.relationAt(`ShopDB/public/tables/${from}.d2`));
      await pause(500);
      await updateLinksInMarkdown(updateLinks);
      const running = vscode.commands.executeCommand('d2PsqlModel.tree.rename', element('ShopDB', 'public', from), to);
      await pause(1500);
      assert.ok(existsSync(file(`ShopDB/public/tables/${from}.d2`)), 'Nothing changes before the preview is confirmed');
      await vscode.commands.executeCommand('refactorPreview.apply');
      await running;
      await waitFor(() => existsSync(file(`ShopDB/public/tables/${to}.d2`)));
      await pause(1500);
    };

    await confirm('customer', 'client', 'always');
    // The list of remaining mentions opens over the renamed table.
    await waitFor(() => activePath().endsWith('/tables/client.d2'));
    assert.ok(activePath().endsWith('/tables/client.d2'));
    await expectFindings();
    await waitFor(() => vscode.workspace.textDocuments.every(document => !document.isDirty));
    const renamed = snapshot();
    assert.match(renamed[join('ShopDB', 'public', 'README.md')]!, /\| \[client\]\(\.\/tables\/client\.md\) \| Odběratel zboží \|/);
    assert.equal(Object.keys(renamed).filter(path => /customer\.(d2|md|settings)/.test(path)).length, 0);
    assert.match(renamed[join('LogDB', 'public', 'tables', 'event_log.d2')]!, /event_log <-> client:/);

    // `client` is mentioned nowhere else, so the preview has nothing to confirm and still has to appear.
    await confirm('client', 'customer', undefined);
    await expectFindings();
    await waitFor(() => JSON.stringify(snapshot()) === JSON.stringify(original));
    assert.deepEqual(snapshot(), original);
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  },

  async 'new database and schema, rename of the database'() {
    const readme = file('README.md');
    const original = readFileSync(readme, 'utf8');
    writeFileSync(readme, `${original}\n## Databáze a schémata\n\n| Databáze | Schéma | Obsah |\n|---|---|---|\n`
      + '| `ShopDB` | [public](./ShopDB/public/README.md) | Obchod |\n');
    const outside = join(workspace, 'notes.txt');
    writeFileSync(outside, 'See docs/model/TempDB/public');
    const { root: modelRoot } = store.models[0]!;
    await applySchema(store, modelRoot, { database: 'TempDB', schema: 'public', description: 'Dočasná data' });
    assert.ok(activePath().endsWith('/TempDB/public/README.md'));
    await applySchema(store, modelRoot, { database: 'TempDB', schema: 'jobs', description: 'Úlohy' });
    for (const directory of ['diagrams', 'tables', 'views']) assert.ok(existsSync(file(`TempDB/public/${directory}/.gitkeep`)));
    assert.match(readFileSync(readme, 'utf8'), /\| `TempDB` \| \[jobs\]\(\.\/TempDB\/jobs\/README\.md\) \| Úlohy \|/);
    await waitFor(() => tree.getChildren().some(({ node, children }) => node?.label === 'TempDB' && children.length === 2));
    assert.equal(tree.getTreeItem(element('TempDB')).contextValue, 'database');
    assert.equal(tree.getTreeItem(element('TempDB', 'jobs')).contextValue, 'schema');
    await expectFindings();

    await updateLinksInMarkdown('always');
    const running = vscode.commands.executeCommand('d2PsqlModel.tree.rename', element('TempDB'), 'OtherDB');
    await pause(1500);
    assert.ok(existsSync(file('TempDB')), 'Nothing changes before the preview is confirmed');
    await vscode.commands.executeCommand('refactorPreview.apply');
    await running;
    await waitFor(() => existsSync(file('OtherDB/jobs/tables/.gitkeep')) && !existsSync(file('TempDB')));
    assert.ok(!existsSync(file('TempDB')));
    await pause(1500);
    assert.match(readFileSync(readme, 'utf8'), /\| `OtherDB` \| \[public\]\(\.\/OtherDB\/public\/README\.md\) \| Dočasná data \|/);
    assert.match(readFileSync(readme, 'utf8'), /\| `OtherDB` \| \[jobs\]\(\.\/OtherDB\/jobs\/README\.md\) \| Úlohy \|/);
    await waitFor(() => /OtherDB/.test(readFileSync(readme, 'utf8')) && /OtherDB/.test(readFileSync(file('OtherDB/jobs/README.md'), 'utf8')));
    assert.doesNotMatch(readFileSync(readme, 'utf8') + readFileSync(file('OtherDB/jobs/README.md'), 'utf8'), /TempDB/);
    await waitFor(() => tree.getChildren().some(({ node }) => node?.label === 'OtherDB'));
    assert.ok(!tree.getChildren().some(({ node }) => node?.label === 'TempDB'));
    await expectFindings();
    // The search lists the file outside the model, which stays as it was.
    await pause(1500);
    await vscode.commands.executeCommand('search.action.openInEditor');
    await waitFor(() => /notes\.txt/.test(vscode.window.activeTextEditor?.document.getText() ?? ''));
    assert.match(vscode.window.activeTextEditor!.document.getText(), /1 result - 1 file[\s\S]*notes\.txt/);
    assert.match(readFileSync(outside, 'utf8'), /TempDB/);

    await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');

    // The first renaming was done without the event that VS Code uses to change links, this one is the usual one.
    await updateLinksInMarkdown(undefined);
    const jobs = vscode.Uri.file(file('OtherDB/jobs/README.md'));
    await vscode.window.showTextDocument(jobs);
    const again = vscode.commands.executeCommand('d2PsqlModel.tree.rename', element('OtherDB'), 'ThirdDB');
    await pause(1500);
    await vscode.commands.executeCommand('refactorPreview.apply');
    await again;
    assert.ok(!existsSync(file('OtherDB')));
    assert.doesNotMatch(readFileSync(readme, 'utf8') + readFileSync(file('ThirdDB/jobs/README.md'), 'utf8'), /OtherDB/);
    await expectFindings();
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    rmSync(outside);
    await remove(file('ThirdDB'));
    writeFileSync(readme, original);
    await waitFor(() => !tree.getChildren().some(({ node }) => node?.label === 'ThirdDB'));
    await expectFindings();
  },

  async 'rename a database whose directories VS Code watches'() {
    const snapshot = () => Object.fromEntries(readdirSync(root, { recursive: true, encoding: 'utf8' })
      .filter(path => /\.\w+$/.test(path)).sort().map(path => [path, readFileSync(file(path), 'utf8')]));
    const original = snapshot();
    const confirm = async (from: string, to: string, updateLinks: 'always' | undefined) => {
      await updateLinksInMarkdown('always');
      await vscode.workspace.getConfiguration('markdown')
        .update('updateLinksOnFileMove.enabled', updateLinks, vscode.ConfigurationTarget.Workspace);
      await waitFor(() => tree.getChildren().some(({ node }) => node?.label === from));
      // Links are validated in open documents, their targets are then watched.
      await vscode.window.showTextDocument(vscode.Uri.file(file(`${from}/public/README.md`)), { preview: false });
      await pause(3000);
      if (process.platform === 'win32') assert.throws(() => renameSync(file(from), file(to)), /EPERM/);
      const running = vscode.commands.executeCommand('d2PsqlModel.tree.rename', element(from), to);
      await pause(1500);
      await vscode.commands.executeCommand('refactorPreview.apply');
      await running;
      await pause(1500);
      assert.ok(!existsSync(file(from)), 'Nothing remains in the old place');
      await waitFor(() => vscode.workspace.textDocuments.every(({ isDirty }) => !isDirty));
      await expectFindings();
      assert.ok(vscode.workspace.textDocuments.some(({ uri }) => uri.fsPath.toLowerCase() === file(`${to}/public/README.md`).toLowerCase()));
    };
    await confirm('ShopDB', 'StoreDB', 'always');
    assert.doesNotMatch(readFileSync(file('StoreDB/public/README.md'), 'utf8'), /ShopDB/);
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await confirm('StoreDB', 'ShopDB', undefined);
    assert.deepEqual(snapshot(), original);
    await updateLinksInMarkdown(undefined);
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  },

  async 'the preview lists only files that change'() {
    const { root: modelRoot, model } = store.models[0]!;
    const read = (path: string) => existsSync(file(path)) ? readFileSync(file(path), 'utf8') : undefined;
    const documents = new Map(model.paths().filter(path => path.endsWith('.md')).map(path => [path, read(path)!]));
    const plan = planDatabaseRename(model, 'ShopDB', 'StoreDB', documents);
    const listed = createEdit(modelRoot, { ...plan, files: [] }).entries().map(([uri]) => uri.fsPath.toLowerCase());
    const changed = new Set(plan.changes.map(({ path }) => file(path).toLowerCase()));
    assert.ok(listed.length > 0);
    assert.deepEqual(listed.filter(path => !changed.has(path)), []);
  },

  async 'rename with F2'() {
    const range = await at<{ range: vscode.Range; placeholder: string }>('vscode.prepareRename', INVOICE, 'customer: customer_id');
    assert.equal(range.placeholder, 'customer');
    const document = await vscode.workspace.openTextDocument(file(INVOICE));
    const rename = (name: string) => vscode.commands.executeCommand<vscode.WorkspaceEdit>(
      'vscode.executeDocumentRenameProvider', document.uri, range.range.start, name);
    assert.ok((await rename('client')).entries().length > 5);
    await assert.rejects(Promise.resolve(rename('product')), /already exists/);
    await assert.rejects(at('vscode.prepareRename', INVOICE, 'due_date'));
  },
};

const changes: Tests = {
  async 'unsaved text has precedence over the disk'() {
    const document = await vscode.workspace.openTextDocument(file(PRODUCT));
    await vscode.window.showTextDocument(document);
    const line = document.getText().split(/\r?\n/).findIndex(text => text.includes('# Hmotnost'));
    const start = document.lineAt(line).text.indexOf('Hmotnost');
    const edit = new vscode.WorkspaceEdit();
    edit.replace(document.uri, new vscode.Range(line, start, line, start + 1), 'h');
    await vscode.workspace.applyEdit(edit);
    await expectFindings(`M502 product.d2:${line + 1}`);

    const [diagnostic] = vscode.languages.getDiagnostics(document.uri);
    assert.equal(diagnostic!.severity, vscode.DiagnosticSeverity.Information);
    assert.equal(document.getText(diagnostic!.range), 'hmotnost v kg');

    // A change on the disk must not replace the text in the editor.
    const restore = replaceOnDisk(PRODUCT, 'product: {', 'products: {');
    await pause(1500);
    assert.deepEqual(findings(), [`M502 product.d2:${line + 1}`]);
    restore();

    await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
    await expectFindings();
  },

  async 'new table and view'() {
    const readme = file('ShopDB/documents/README.md');
    const original = readFileSync(readme, 'utf8');
    const gitkeep = file('ShopDB/documents/views/.gitkeep');
    assert.ok(existsSync(gitkeep));
    const schema = { database: 'ShopDB', schema: 'documents', description: 'Popis položky', hasAuditColumns: true };
    await applyCreation(store.models[0]!, { ...schema, kind: 'table', name: 'archive' });
    assert.ok(activePath().endsWith('/documents/tables/archive.d2'));
    await applyCreation(store.models[0]!, { ...schema, kind: 'view', name: 'archive_view' });
    assert.ok(!existsSync(gitkeep));
    assert.match(readFileSync(readme, 'utf8'), /## Tabulky[^#]*\[archive\][^#]*\[document\][^#]*## Pohledy[^#]*\[archive_view\]/);
    await waitFor(() => store.models[0]!.model.relations.some(({ name }) => name === 'archive_view'));
    await pause(500);
    assert.deepEqual(findings(), []);

    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    for (const path of ['tables/archive', 'views/archive_view']) {
      for (const extension of ['d2', 'md']) rmSync(file(`ShopDB/documents/${path}.${extension}`));
    }
    writeFileSync(readme, original);
    await expectFindings();
  },

  async 'new model in a workspace without one'() {
    const moved = join(dirname(workspace), 'moved-model');
    await rename(root, moved);
    await waitFor(() => store.models.length === 0);
    assert.equal(store.models.length, 0);
    const workspaceUri = vscode.Uri.file(workspace);
    await applySchema(store, workspaceUri, { database: 'FirstDB', schema: 'public', description: 'První data' });
    assert.equal(store.models.length, 1);
    await applyCreation(store.models[0]!, {
      database: 'FirstDB', schema: 'public', kind: 'table', name: 'item', description: 'Položka', hasAuditColumns: true,
    });
    await waitFor(() => store.models[0]!.model.relations.length === 1);
    await expectFindings();
    assert.match(readFileSync(join(workspace, 'README.md'), 'utf8'), /\[public\]\(\.\/FirstDB\/public\/README\.md\) \| První data/);

    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    for (const path of ['FirstDB', 'common', 'README.md']) await remove(join(workspace, path));
    await rename(moved, root);
    await waitFor(() => store.models[0]?.root.fsPath.toLowerCase() === root.toLowerCase());
    assert.equal(store.models.length, 1);
    await expectFindings();
  },

  async 'saving D2 updates the documentation'() {
    const path = PRODUCT.replace('.d2', '.md');
    const [originalD2, originalMd] = [PRODUCT, path].map(item => readFileSync(file(item), 'utf8'));
    const document = await vscode.workspace.openTextDocument(file(PRODUCT));
    const replace = async (from: string, to: string) => {
      const offset = document.getText().indexOf(from);
      assert.ok(offset >= 0, from);
      const edit = new vscode.WorkspaceEdit();
      edit.replace(document.uri, new vscode.Range(document.positionAt(offset), document.positionAt(offset + from.length)), to);
      await vscode.workspace.applyEdit(edit);
      await document.save();
    };
    const expectRow = async (row: string) => {
      await waitFor(() => readFileSync(file(path), 'utf8').includes(row));
      assert.ok(readFileSync(file(path), 'utf8').includes(row), row);
    };
    await replace('  weight:', '  color: text {constraint: [null]}\n  weight:');
    await expectRow('| color | text | null |  |');
    await replace('  color: text {constraint: [null]}', '  color: text {constraint: [null]} # Barva');
    await expectRow('| color | text | null | Barva |');
    await replace('# Barva', '# Barva zboží');
    await expectRow('| color | text | null | Barva zboží |');
    await expectFindings();

    await configure('updateDocumentationOnSave', false);
    await replace('# Barva zboží', '# Odstín');
    await pause(500);
    await expectRow('| Barva zboží |');
    await configure('updateDocumentationOnSave', undefined);

    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    writeFileSync(file(PRODUCT), originalD2!);
    writeFileSync(file(path), originalMd!);
    await waitFor(() => store.models[0]!.model.text(path) === document.getText());
    await expectFindings();
  },

  async 'foreign key: semicolon, edge and relationships in the documentation'() {
    const path = PRODUCT.replace('.d2', '.md');
    const [originalD2, originalMd] = [PRODUCT, path].map(item => readFileSync(file(item), 'utf8'));
    const document = await vscode.workspace.openTextDocument(file(PRODUCT));
    const line = document.getText().split(/\r?\n/).findIndex(text => text.startsWith('  weight:'));
    const edit = new vscode.WorkspaceEdit();
    edit.insert(document.uri, new vscode.Position(line, 0), '  owner_id: uuid {constraint: [null; foreign_key: customer.id]} # Vlastník\n');
    await vscode.workspace.applyEdit(edit);
    await document.save();
    const fix = async (code: string, title: string) => {
      const find = () => vscode.languages.getDiagnostics(document.uri).find(item => item.code === code);
      await waitFor(() => !!find());
      const actions = await vscode.commands.executeCommand<vscode.CodeAction[]>(
        'vscode.executeCodeActionProvider', document.uri, find()!.range, vscode.CodeActionKind.QuickFix.value);
      const action = actions.find(item => item.title.includes(title));
      assert.ok(action?.edit, title);
      await vscode.workspace.applyEdit(action.edit);
      await document.save();
      // Older findings must not be mistaken for those of the new text.
      await pause(800);
    };
    await fix('M106', 'semicolon');
    await fix('M104', 'Add edge to "customer"');
    assert.match(document.getText(), /product <-> customer: owner_id = id \{\r?\n  class: many_to_one\r?\n\}/);
    await expectFindings();
    await waitFor(() => readFileSync(file(path), 'utf8').includes('- **product** → **[customer](./customer.md)**: `owner_id` = `id`'));
    const documentation = readFileSync(file(path), 'utf8');
    assert.match(documentation, /## Vztahy\r?\n\r?\n- \*\*product\*\* → \*\*\[customer\]\(\.\/customer\.md\)\*\*: `owner_id` = `id`/);
    assert.match(documentation, /\| owner_id \| uuid \| null, foreign_key \(`customer\.id`\) \| Vlastník \|/);

    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    writeFileSync(file(PRODUCT), originalD2!);
    writeFileSync(file(path), originalMd!);
    await waitFor(() => store.models[0]!.model.text(path)!.length === originalMd!.length);
    await expectFindings();
  },

  async 'quick fix of the documentation'() {
    const path = 'ShopDB/public/tables/product.md';
    const restore = replaceOnDisk(path, '| varchar(20) | not null |', '| varchar(30) | null |');
    await expectFindings('M203 product.md:12', 'M203 product.md:12');
    const document = await vscode.workspace.openTextDocument(file(path));
    const [diagnostic] = vscode.languages.getDiagnostics(document.uri);
    const actions = await vscode.commands.executeCommand<vscode.CodeAction[]>(
      'vscode.executeCodeActionProvider', document.uri, diagnostic!.range, vscode.CodeActionKind.QuickFix.value);
    const action = actions.find(({ title }) => title.includes('Sloupce'));
    assert.ok(action?.edit);
    await vscode.workspace.applyEdit(action.edit);
    assert.match(document.getText(), /\| code \| varchar\(20\) \| not null \|/);
    await expectFindings();
    await vscode.window.showTextDocument(document);
    await vscode.commands.executeCommand('workbench.action.files.revert');
    restore();
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await expectFindings();
  },

  async 'file changed outside the editor'() {
    const restore = replaceOnDisk(PRODUCT, 'product: {', 'products: {');
    await expectFindings('M001 product.d2:3');
    restore();
    await expectFindings();
  },

  async 'file deleted and created outside the editor'() {
    const path = file('ShopDB/public/tables/product.md');
    const text = readFileSync(path);
    rmSync(path);
    await expectFindings('M201 product.d2:3');
    writeFileSync(path, text);
    await expectFindings();
  },

  async 'directory renamed outside the editor'() {
    const schemas = file('ShopDB/public/json-schemes');
    await rename(schemas, `${schemas}-old`);
    await expectFindings('M401 customer.d2:8', 'M401 customer.d2:8');
    await rename(`${schemas}-old`, schemas);
    await expectFindings();
  },

  async 'severity settings'() {
    const restore = replaceOnDisk(PRODUCT, 'product: {', 'products: {');
    await expectFindings('M001 product.d2:3');
    await configure('checks', { M001: 'off' });
    await expectFindings();
    await configure('checks', { M001: 'warning' });
    await expectFindings('M001 product.d2:3');
    assert.equal(
      vscode.languages.getDiagnostics(vscode.Uri.file(file(PRODUCT)))[0]!.severity, vscode.DiagnosticSeverity.Warning);
    await configure('checks', undefined);
    restore();
    await expectFindings();
  },

  async 'roots settings replace the detection'() {
    const restore = replaceOnDisk(PRODUCT, 'product: {', 'products: {');
    await expectFindings('M001 product.d2:3');
    await configure('roots', ['missing']);
    await expectFindings();
    await configure('roots', ['docs/model']);
    await expectFindings('M001 product.d2:3');
    await configure('roots', undefined);
    restore();
    await expectFindings();
  },

  async 'model added to and removed from the workspace'() {
    const copy = join(dirname(root), 'copy');
    cpSync(root, copy, { recursive: true });
    writeFileSync(join(copy, 'ShopDB', 'public', 'seeds', 'customer_status.json'), '{}');
    await expectFindings('M402 customer_status.json:1');
    // Moving reports only the directory, not the files in it.
    const moved = join(workspace, 'moved');
    await rename(copy, moved);
    await waitFor(() => vscode.languages.getDiagnostics()
      .some(([uri, diagnostics]) => diagnostics.length > 0 && uri.path.includes('/moved/')));
    await expectFindings('M402 customer_status.json:1');
    rmSync(moved, { recursive: true });
    await expectFindings();
  },
};

export async function run(): Promise<void> {
  const extension = vscode.extensions.getExtension('fykcz.d2-psql-model');
  assert.ok(extension);
  ({ store, tree, preview } = await extension.activate() as { store: ModelStore; tree: ModelTree; preview: ModelPreview });

  const tests = { navigation, tree: treeTests, preview: previewTests, changes, renaming, external, locked }[process.env.TEST_GROUP!]
    ?? { ...navigation, ...treeTests, ...previewTests, ...changes, ...renaming };
  // The tests share one workspace, so a failed one would break those behind it.
  for (const [name, test] of Object.entries(tests)) {
    if (process.env.TEST_NAME && !name.includes(process.env.TEST_NAME)) continue;
    try {
      await test();
    } catch (error) {
      console.error(`  FAIL ${name}`, error);
      throw error;
    }
    console.log(`  ok   ${name}`);
  }
}
