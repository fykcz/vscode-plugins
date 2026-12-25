import { beforeAll, describe, expect, test } from 'vitest';
import { loadModel } from '../src/core/loader';
import type { Model } from '../src/core/model';
import {
  counterpart, definitionAt, descriptionToMarkdown, incomingLocations, referencesTo, relatedFiles, symbolAt,
  type Location,
} from '../src/core/navigation';
import { MODEL_ROOT } from './fixtures';

const T = 'ShopDB/public/tables';
let model: Model;
beforeAll(async () => { model = await loadModel(MODEL_ROOT); });

const lines = (path: string) => model.text(path)!.split(/\r?\n/);

/** Position marked by `|` in a part of a line, e.g. `foreign_key; cust|omer.id`. */
function position(path: string, marked: string) {
  const text = marked.replace('|', '');
  const line = lines(path).findIndex(l => l.includes(text));
  expect(line, marked).toBeGreaterThanOrEqual(0);
  return { line, character: lines(path)[line]!.indexOf(text) + marked.indexOf('|') };
}

/** Locations as `file:line text`, with one-based lines. */
const show = (locations: Location[]) => locations.map(({ path, span }) =>
  `${path.split('/').at(-1)}:${span.line + 1} ${lines(path)[span.line]!.slice(span.start, span.end)}`);

describe('definition', () => {
  test.each([
    ['import in a diagram', 'ShopDB/public/diagrams/Invoicing.d2', 'tables/inv|oice\u0000', 'invoice.d2:3 invoice'],
    ['import from another schema', 'ShopDB/public/diagrams/Invoicing.d2', 'documents/tables/docu|ment', 'document.d2:3 document'],
    ['shared file', 'ShopDB/public/diagrams/Invoicing.d2', 'common/head|er', 'header.d2:1 '],
    ['edge target', `${T}/invoice.d2`, '<-> |customer: customer_id', 'customer.d2:3 customer'],
    ['end of the edge target', `${T}/invoice.d2`, '<-> customer|: customer_id', 'customer.d2:3 customer'],
    ['edge target in another schema', `${T}/invoice.d2`, '<-> docu|ment', 'document.d2:3 document'],
    ['edge target in another database', 'LogDB/public/tables/event_log.d2', '<-> cust|omer', 'customer.d2:3 customer'],
    ['column in a constraint', `${T}/invoice_line.d2`, 'stock.ware|house_code', 'stock.d2:5 warehouse_code'],
    ['table in a constraint', `${T}/invoice_line.d2`, 'sto|ck.warehouse_code', 'stock.d2:5 warehouse_code'],
    ['source column of an edge', `${T}/invoice.d2`, 'customer: custo|mer_id', 'invoice.d2:7 customer_id'],
    ['target column of an edge', `${T}/customer.d2`, 'status_id = i|d', 'customer_status.d2:6 id'],
  ])('%s', (_name, path, marked, expected) => {
    // NUL marks the end of the line.
    const at = marked.endsWith('\u0000')
      ? { line: lines(path).findIndex(l => l.endsWith(marked.slice(0, -1).replace('|', ''))), character: 14 }
      : position(path, marked);
    expect(show(definitionAt(model, path, at)?.targets ?? [])).toEqual([expected]);
  });

  test.each([
    ['type', `${T}/invoice.d2`, 'customer_id: uu|id'],
    ['comment', `${T}/invoice.d2`, '# Odběr|atel'],
    ['file outside the model', 'missing.d2', ''],
  ])('nothing for %s', (_name, path, marked) => {
    expect(definitionAt(model, path, marked ? position(path, marked) : { line: 0, character: 0 })).toBeUndefined();
  });
});

test('references include edges, constraints and imports', () => {
  expect(show(referencesTo(model, model.relationAt(`${T}/stock.d2`)!)).sort()).toEqual([
    'Stock.d2:5 ../tables/stock',
    'invoice_line.d2:16 stock',
    'invoice_line.d2:7 stock',
    'invoice_line.d2:8 stock',
    'stock_reservation.d2:10 stock',
    'stock_reservation.d2:6 stock',
    'stock_reservation.d2:7 stock',
  ]);
});

test('incoming edges include those from the table itself', () => {
  expect(show(incomingLocations(model, model.relationAt(`${T}/invoice.d2`)!)).filter(l => l.startsWith('invoice.d2')))
    .toHaveLength(1);
});

test('symbol of a table and of a column', () => {
  const path = `${T}/invoice.d2`;
  expect(symbolAt(model, path, position(path, 'inv|oice: {'))).toMatchObject({ kind: 'relation', relations: [{ name: 'invoice' }] });
  expect(symbolAt(model, path, position(path, 'due_|date: date'))).toMatchObject({ kind: 'row', rows: [{ row: { name: { text: 'due_date' } } }] });
  expect(symbolAt(model, path, position(path, 'ix_|invoice_open'))).toMatchObject({ kind: 'row', rows: [{ row: { kind: 'index' } }] });
});

test('related files', () => {
  const files = (name: string) => relatedFiles(model, model.relationAt(`${T}/${name}.d2`)!);
  expect(files('customer')).toEqual({
    documentation: `${T}/customer.md`,
    seed: undefined,
    jsonSchemas: ['json', 'md'].map(e => `ShopDB/public/json-schemes/customer.settings.schema.${e}`),
  });
  expect(files('customer_status')).toMatchObject({ seed: 'ShopDB/public/seeds/customer_status.json', jsonSchemas: [] });
});

test('counterpart', () => {
  expect(counterpart(`${T}/a.d2`)).toBe(`${T}/a.md`);
  expect(counterpart('ShopDB/public/diagrams/A.md')).toBe('ShopDB/public/diagrams/A.d2');
  expect(counterpart('ShopDB/public/README.md')).toBeUndefined();
  expect(counterpart('common/header.d2')).toBeUndefined();
});

test('description keeps code and escapes the rest', () => {
  expect(descriptionToMarkdown('`a_b` = *x* <b> [y](z)')).toBe('`a_b` = \\*x\\* \\<b\\> \\[y\\]\\(z\\)');
  expect(descriptionToMarkdown('one ` tick')).toBe('one \\` tick');
});
