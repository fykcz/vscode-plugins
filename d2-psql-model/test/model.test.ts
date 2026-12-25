import { join } from 'node:path';
import { beforeEach, expect, test } from 'vitest';
import { findRoots, isRoot, loadModel } from '../src/core/loader';
import { Model } from '../src/core/model';
import { MODEL_ROOT } from './fixtures';

let model: Model;
beforeEach(async () => { model = await loadModel(MODEL_ROOT); });

const at = (path: string) => model.relationAt(path)!;
const CUSTOMER = 'ShopDB/public/tables/customer.d2';

test('finds model roots', async () => {
  expect(await findRoots(import.meta.dirname)).toEqual([MODEL_ROOT]);
  expect(await findRoots(MODEL_ROOT)).toEqual([MODEL_ROOT]);
  expect(await isRoot(join(MODEL_ROOT, 'ShopDB'))).toBe(false);
});

test('database, schema, name and kind come from the path', () => {
  expect(at('ShopDB/public/views/invoice_summary_view.d2'))
    .toMatchObject({ database: 'ShopDB', schema: 'public', name: 'invoice_summary_view', kind: 'view' });
  expect(at('LogDB/public/tables/event_log.d2')).toMatchObject({ database: 'LogDB', kind: 'table' });
});

test('incoming edges come from the whole model', () => {
  expect(model.incoming(at(CUSTOMER)).map(r => `${r.source.name}.${r.edge.columns[0]!.source.text}`)).toEqual([
    'event_log.customer_id',
    'customer_vip.customer_id',
    'invoice.customer_id',
    'invoice.payer_id',
  ]);
});

test('diagrams showing a table', () => {
  expect(model.diagramsOf(at(CUSTOMER)).map(d => d.name)).toEqual(['Events', 'Invoicing']);
  expect(model.diagramsOf(at('ShopDB/public/tables/catalog_item.d2'))).toEqual([]);
});

test('name lookup prefers the same schema, then the same database', () => {
  const databases = (database: string, schema: string) =>
    model.resolve('customer', { database, schema }).map(r => `${r.database}/${r.schema}`);
  expect(databases('LogDB', 'public')).toEqual(['ShopDB/public']);
  model.setFile('LogDB/other/tables/customer.d2', 'customer: {\n}');
  expect(databases('LogDB', 'public')).toEqual(['LogDB/other']);
  expect(databases('ShopDB', 'documents')).toEqual(['ShopDB/public']);
  expect(databases('Other', 'public')).toEqual(['LogDB/other', 'ShopDB/public']);
});

test('a change updates the index and keeps other files parsed', () => {
  const untouched = model.d2File('ShopDB/public/tables/product.d2');
  model.setFile('ShopDB/public/tables/customer_vip.d2', 'customer_vip: {\n}');
  expect(model.incoming(at(CUSTOMER)).map(r => r.source.name)).not.toContain('customer_vip');
  model.removeFile('ShopDB/public/tables/invoice.d2');
  expect(model.incoming(at(CUSTOMER)).map(r => r.source.name)).toEqual(['event_log']);
  expect(model.d2File('ShopDB/public/tables/product.d2')).toBe(untouched);
});

test('ignores files outside the model structure', () => {
  expect(Model.accepts('ShopDB/public/diagrams/images/Stock.png')).toBe(false);
  expect(Model.accepts('docs/notes.md')).toBe(false);
  expect(Model.accepts('common/header.d2')).toBe(true);
});
