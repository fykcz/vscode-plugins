import assert from 'node:assert/strict';
import { cpSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import * as vscode from 'vscode';

const workspace = vscode.workspace.workspaceFolders![0]!.uri.fsPath;
const root = join(workspace, 'docs', 'model');
const PRODUCT = 'ShopDB/public/tables/product.d2';
const file = (path: string) => join(root, path);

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

const tests: Record<string, () => Promise<void>> = {
  async 'the made-up model has no findings'() {
    await pause(1000);
    await expectFindings();
  },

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
    renameSync(schemas, `${schemas}-old`);
    await expectFindings('M401 customer.d2:8', 'M401 customer.d2:8');
    renameSync(`${schemas}-old`, schemas);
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
    renameSync(copy, moved);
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
  await extension.activate();

  // The tests share one workspace, so a failed one would break those behind it.
  for (const [name, test] of Object.entries(tests)) {
    try {
      await test();
    } catch (error) {
      console.error(`  FAIL ${name}`, error);
      throw error;
    }
    console.log(`  ok   ${name}`);
  }
}
