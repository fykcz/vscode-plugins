import { beforeEach, describe, expect, test } from 'vitest';
import { checkModel } from '../src/core/checks';
import { createRelation, schemasOf, validateDescription, validateName, type NewRelation } from '../src/core/creation';
import { loadModel } from '../src/core/loader';
import type { Model } from '../src/core/model';
import { MODEL_ROOT } from './fixtures';

const README = 'ShopDB/public/README.md';
let model: Model;
beforeEach(async () => {
  model = await loadModel(MODEL_ROOT);
  for (const path of model.paths()) model.setFile(path, model.text(path)!.replaceAll('\r\n', '\n'));
});

const PUBLIC = { database: 'ShopDB', schema: 'public' };
const newTable: NewRelation = { ...PUBLIC, kind: 'table', name: 'delivery', description: 'Dodávka zboží', hasAuditColumns: false };

/** Applies the creation to the model in memory; the result must have no findings. */
function create(relation: NewRelation) {
  const creation = createRelation(model, relation);
  for (const [path, text] of creation.files) {
    expect(model.has(path)).toBe(false);
    model.setFile(path, text);
  }
  if (creation.readme) {
    const { path, edit } = creation.readme;
    const lines = model.text(path)!.split('\n');
    lines.splice(edit.start, edit.end - edit.start, ...edit.lines);
    model.setFile(path, lines.join('\n'));
  }
  expect(checkModel(model)).toEqual([]);
  return creation;
}

/** Names linked in a section of the README. */
const listed = (path: string, title: string) =>
  [...model.text(path)!.split(`## ${title}\n`)[1]!.split('\n## ')[0]!.matchAll(/^(?:\| |- )\[(\w+)\]/gm)].map(match => match[1]);

test('table', () => {
  const { files, d2Path, gitkeep } = create(newTable);
  expect(d2Path).toBe('ShopDB/public/tables/delivery.d2');
  expect(gitkeep).toBe('ShopDB/public/tables/.gitkeep');
  expect(files.get(d2Path)).toBe(`...@../../../common/header

delivery: { # Dodávka zboží
  shape: sql_table
  id: uuid {constraint: [not null; default: uuid_generate_v7(); primary_key]}
}
`);
  expect(files.get('ShopDB/public/tables/delivery.md')).toBe(`# delivery

Dodávka zboží.

Definice tabulky: [delivery.d2](./delivery.d2)

## Sloupce

| Sloupec | Typ | Omezení | Popis |
|---------|-----|---------|-------|
| id | uuid | not null, default: \`uuid_generate_v7()\`, primary_key | Unikátní identifikátor záznamu |

## Účel

TODO: Podrobněji popsat, k čemu tabulka slouží.
`);
  const names = listed(README, 'Tabulky');
  expect(names[names.indexOf('delivery') - 1]).toBe('customer_vip');
  expect(names[names.indexOf('delivery') + 1]).toBe('invoice');
});

test('table with audit columns', () => {
  create({ ...newTable, hasAuditColumns: true });
  expect(model.relationAt('ShopDB/public/tables/delivery.d2')!.table!.rows.map(row => row.name.text))
    .toEqual(['id', 'created_at', 'created_by', 'updated_at', 'updated_by']);
});

test('view', () => {
  const { files } = create({ ...newTable, kind: 'view', name: 'delivery_view' });
  expect(files.get('ShopDB/public/views/delivery_view.d2')).toContain('  class: view\n  id: uuid {constraint: [not null]}\n');
  expect(files.get('ShopDB/public/views/delivery_view.md')).toContain('## Definice pohledu\n\n```sql\n-- TODO\n```\n');
  expect(listed(README, 'Pohledy')).toEqual(['delivery_view', 'invoice_summary_view']);
});

describe('schema README', () => {
  test('item at the end', () => {
    create({ ...newTable, name: 'zone' });
    expect(listed(README, 'Tabulky').at(-1)).toBe('zone');
  });

  test('missing section is created in its place', () => {
    create({ ...newTable, database: 'LogDB', kind: 'view', name: 'event_view' });
    expect([...model.text('LogDB/public/README.md')!.matchAll(/^## (.*)/gm)].map(match => match[1]))
      .toEqual(['Tabulky', 'Pohledy', 'Diagramy']);
    create({ ...newTable, schema: 'documents', kind: 'view', name: 'document_view' });
    expect(model.text('ShopDB/documents/README.md')).toMatch(/\|\n\n## Pohledy\n\n\| Pohled \| Popis \|\n\|---\|---\|\n\| \[document_view\].*\|\n$/);
  });

  test('bullet list', () => {
    model.setFile('ShopDB/documents/README.md',
      '# documents\n\n## Tabulky\n\n- [document](./tables/document.md) – X\n- [document_content](./tables/document_content.md) – Y\n');
    create({ ...newTable, schema: 'documents', name: 'archive' });
    expect(model.text('ShopDB/documents/README.md')).toContain('\n- [archive](./tables/archive.md) – Dodávka zboží\n- [document]');
  });

  test('missing file is created', () => {
    const { readme } = create({ ...newTable, database: 'NewDB' });
    expect(readme).toBeUndefined();
    expect(listed('NewDB/public/README.md', 'Tabulky')).toEqual(['delivery']);
  });
});

test('line breaks follow the model', () => {
  model.setFile('common/header.d2', 'direction: down\r\n');
  for (const text of createRelation(model, newTable).files.values()) expect(text.replaceAll('\r\n', '')).not.toMatch(/[\r\n]/);
});

test('name', () => {
  const validate = (name: string, kind: NewRelation['kind'] = 'table') => validateName(model, PUBLIC, kind, name);
  expect(validate('delivery')).toBeUndefined();
  expect(validate('document')).toBeUndefined();
  for (const name of ['', 'Delivery', '1st', 'a-b', 'dodávka', 'customer', 'invoice_summary_view']) expect(validate(name), name).toBeDefined();
  expect(validate('delivery', 'view')).toBeDefined();
  expect(validate('delivery_view', 'view')).toBeUndefined();
});

test('description', () => {
  expect(validateDescription('Dodávka')).toBeUndefined();
  for (const text of [' ', 'dodávka', 'Dodávka.']) expect(validateDescription(text), text).toBeDefined();
});

test('schemas', () => {
  expect(schemasOf(model).map(({ database, schema }) => `${database}/${schema}`)).toEqual(['LogDB/public', 'ShopDB/documents', 'ShopDB/public']);
});
