import { cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runTests } from '@vscode/test-electron';

/**
 * Runs the suite in a real VS Code with its own profile and a temporary copy of the made-up model.
 * TEST_GROUP selects a part of the suite: "navigation", "tree", "preview", "changes", "renaming", "locked", or "external", which checks
 * a temporary copy of the model in MODEL_PATH.
 * TEST_NAME runs only the tests whose name contains the text.
 * VSCODE_PATH selects an installed VS Code; otherwise the oldest supported version is downloaded.
 */
const project = join(import.meta.dirname, '..');
const temporary = mkdtempSync(join(tmpdir(), 'd2-psql-model-'));
const workspace = join(temporary, 'workspace');
mkdirSync(workspace);
cpSync(process.env.MODEL_PATH ?? join(project, 'test', 'fixtures', 'model'), join(workspace, 'docs', 'model'), { recursive: true });

try {
  await runTests({
    ...(process.env.VSCODE_PATH ? { vscodeExecutablePath: process.env.VSCODE_PATH } : { version: '1.100.0' }),
    extensionDevelopmentPath: project,
    extensionTestsPath: join(project, 'out', 'suite.js'),
    launchArgs: [
      workspace,
      '--disable-extensions',
      '--disable-workspace-trust',
      `--user-data-dir=${join(temporary, 'user')}`,
      `--extensions-dir=${join(temporary, 'extensions')}`,
    ],
  });
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  rmSync(temporary, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
