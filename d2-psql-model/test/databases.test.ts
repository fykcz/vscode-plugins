import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { beforeEach, describe, expect, test } from 'vitest';
import { checkModel } from '../src/core/checks';
import { createRelation } from '../src/core/creation';
import {
  createCommonFiles, createCommonReadme, createSchema, planDatabaseRename, validateDatabaseName, validateSchemaName,
} from '../src/core/databases';
import { isRoot, loadModel } from '../src/core/loader';
import type { Model } from '../src/core/model';
import { buildTree } from '../src/core/tree';
import { MODEL_ROOT } from './fixtures';

let model: Model;
beforeEach(async () => { model = await loadModel(MODEL_ROOT); });

const OVERVIEW = `# Model

| Databáze | Schéma | Obsah |
|---|---|---|
| \`ShopDB\` | [public](./ShopDB/public/README.md) | Obchod |
| \`LogDB\` | [public](./LogDB/public/README.md) | Log |

Konec.
`;

test('schema has directories, README and is visible in the tree', () => {
  const { files, readme } = createSchema({ database: 'NewDB', schema: 'public', description: 'Data' });
  expect([...files.keys()]).toEqual(['diagrams', 'tables', 'views'].map(name => `NewDB/public/${name}/.gitkeep`).concat('NewDB/public/README.md'));
  expect(readme).toBeUndefined();
  for (const [path, text] of files) model.setFile(path, text);
  expect(checkModel(model)).toEqual([]);
  const node = buildTree(model).find(({ label }) => label === 'NewDB');
  expect(node?.children.map(({ label, children }) => [label, children.length])).toEqual([['public', 0]]);
  expect(buildTree(model, 'customer').some(({ label }) => label === 'NewDB')).toBe(false);
});

describe('common README', () => {
  const add = (database: string, schema: string, text = OVERVIEW) => {
    const { readme } = createSchema({ database, schema, description: 'A | b ' }, text);
    if (!readme) return undefined;
    const lines = text.split('\n');
    lines.splice(readme.edit.start, 0, ...readme.edit.lines);
    return lines.filter(line => line.startsWith('|')).slice(2);
  };

  test('row follows the other schemas of the database', () => {
    expect(add('ShopDB', 'jobs')?.[1]).toBe('| `ShopDB` | [jobs](./ShopDB/jobs/README.md) | A \\| b |');
    expect(add('NewDB', 'public')?.[2]).toBe('| `NewDB` | [public](./NewDB/public/README.md) | A \\| b |');
  });

  test('without the overview nothing changes', () => {
    expect(add('NewDB', 'public', '# Model\n\n| A | B |\n|---|---|\n| 1 | 2 |\n')).toBeUndefined();
  });

  test('of a new model accepts another schema', () => {
    const text = createCommonReadme({ database: 'NewDB', schema: 'public', description: 'Data' });
    expect(add('NewDB', 'jobs', text)).toHaveLength(2);
  });
});

test('new model is detected, has no findings and d2 can draw it', async () => {
  const root = mkdtempSync(join(tmpdir(), 'd2-new-model-'));
  try {
    const write = (files: Map<string, string>) => files.forEach((text, path) => {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    });
    write(createCommonFiles());
    write(createSchema({ database: 'NewDB', schema: 'public', description: 'Data' }).files);
    expect(await isRoot(root)).toBe(true);
    const created = await loadModel(root);
    write(createRelation(created, {
      database: 'NewDB', schema: 'public', kind: 'table', name: 'item', description: 'Položka', hasAuditColumns: true,
    }).files);
    const file = join(root, 'NewDB/public/tables/item.d2').replaceAll('\\', '/');
    const edges = ['many_to_one', 'one_to_many', 'one_to_one', 'one_to_one_opt', 'inherits', 'link_to_list_item', 'logical_fk', 'logical_fk_one'];
    const all = join(root, 'all.d2').replaceAll('\\', '/');
    writeFileSync(all, `...@common/header\n...@NewDB/public/tables/item\n${edges.map(name => `item <-> ${name}: {class: ${name}}`).join('\n')}\n...@common/placeholders\n`);
    for (const source of [file, all]) execFileSync('d2', ['validate', source], { stdio: 'pipe' });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);

test('names', () => {
  expect(validateDatabaseName('NewDB', ['ShopDB'])).toBeUndefined();
  for (const name of ['', '1a', 'a-b', 'a/b', 'Účty', 'shopdb', 'common', 'Common']) {
    expect(validateDatabaseName(name, ['ShopDB']), name).toBeDefined();
  }
  expect(validateSchemaName('jobs', ['public'])).toBeUndefined();
  for (const name of ['', 'Jobs', 'public', '..']) expect(validateSchemaName(name, ['public']), name).toBeDefined();
});

test('rename of a database', () => {
  const documents = new Map([
    ['README.md', `${OVERVIEW}\nText ShopDB, ShopDB2 a \`ShopDB.public\`, [web](https://x.cz/ShopDB/a) i https://x.cz/ShopDB\n\n\`\`\`\nUSE ShopDB;\n\`\`\`\n`],
    ...model.paths().filter(path => path.endsWith('.md')).map(path => [path, model.text(path)!] as const),
  ]);
  model.setFile('LogDB/public/json-schemes/a.b.schema.json',
    '{ "$ref": "../../../ShopDB/public/json-schemes/customer.settings.schema.json#/a", "$id": "https://x.cz/ShopDB/a", "x": "ShopDB/y" }');
  const { changes, files } = planDatabaseRename(model, 'ShopDB', 'StoreDB', documents);
  expect(files).toEqual([{ from: 'ShopDB', to: 'StoreDB' }]);
  const line = (path: string, number: number) => (documents.get(path) ?? model.text(path)!).split(/\r?\n/)[number]!;
  for (const { path, span } of changes) expect(line(path, span.line).slice(span.start, span.end)).toBe('ShopDB');
  const places = (path: string) => changes.filter(change => change.path === path).map(({ span }) => span.line);
  // The overview has two in one row, then two in the text and one in the code block.
  expect(places('README.md')).toEqual([4, 4, 9, 9, 12]);
  expect(places('LogDB/public/diagrams/Events.d2')).toEqual([4]);
  expect(places('LogDB/public/json-schemes/a.b.schema.json')).toHaveLength(1);
  // Imports inside the database do not contain its name.
  expect(places('ShopDB/public/diagrams/Stock.d2')).toEqual([]);
});
