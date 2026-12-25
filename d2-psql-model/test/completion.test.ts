import { beforeEach, describe, expect, test } from 'vitest';
import { completionsAt } from '../src/core/completion';
import { loadModel } from '../src/core/loader';
import type { Model } from '../src/core/model';
import { MODEL_ROOT } from './fixtures';

const PATH = 'ShopDB/public/tables/draft.d2';
let model: Model;
beforeEach(async () => { model = await loadModel(MODEL_ROOT); });

const COLUMNS = `  id: uuid {constraint: [not null; primary_key]}
  customer_id: uuid {constraint: [not null; foreign_key; customer.id]} # Odběratel
  warehouse_code: varchar(10) {constraint: [not null; foreign_key; stock.warehouse_code]}
  product_id: uuid {constraint: [not null; foreign_key; stock.product_id]}
`;

/** Suggestions at `|` in the text, together with the replaced part of the line. */
function complete(text: string) {
  const offset = text.indexOf('|');
  const lines = text.slice(0, offset).split('\n');
  const content = text.replace('|', '');
  model.setFile(PATH, content);
  const position = { line: lines.length - 1, character: lines.at(-1)!.length };
  const result = completionsAt(model, PATH, position);
  return result && {
    replaced: content.split('\n')[position.line]!.slice(result.start, result.end),
    labels: result.items.map(item => item.label),
  };
}
const inTable = (line: string) => complete(`draft: {\n${COLUMNS}${line}\n}\n`);
const afterTable = (line: string) => complete(`draft: {\n${COLUMNS}}\n\n${line}\n`);

describe('edge', () => {
  test('target: foreign keys without an edge, then the nearest tables', () => {
    const { labels, replaced } = afterTable('draft <-> cu|')!;
    expect(replaced).toBe('cu');
    expect(labels.slice(0, 3)).toEqual(['customer', 'stock', 'catalog_item']);
    expect(labels.indexOf('document')).toBeGreaterThan(labels.indexOf('stock_reservation'));
    expect(labels.at(-1)).toBe('event_log');
    expect(labels).not.toContain('invoice_summary_view');
    expect(new Set(labels).size).toBe(labels.length);
  });

  test('target that already has an edge is not preferred', () => {
    expect(afterTable('draft <-> customer: customer_id = id\ndraft <-> |')!.labels[0]).toBe('stock');
  });

  test('the rest of the word is replaced', () => {
    expect(afterTable('draft <-> cu|st: customer_id = id')!.replaced).toBe('cust');
  });

  test('label: the whole pair first, then own columns', () => {
    expect(afterTable('draft <-> customer: |')!.labels)
      .toEqual(['customer_id = id', 'id', 'customer_id', 'warehouse_code', 'product_id']);
    expect(afterTable('draft <-> customer: "cust|')!.replaced).toBe('cust');
  });

  test('label of a composite foreign key', () => {
    expect(afterTable('draft <-> stock: |')!.labels[0]).toBe('(warehouse_code, product_id)');
    expect(afterTable('draft <-> stock: (warehouse_code, pro|')).toMatchObject({ replaced: 'pro' });
  });

  test('columns of the target table, primary key first', () => {
    const { labels, replaced } = afterTable('draft <-> customer: customer_id = i|')!;
    expect(replaced).toBe('i');
    expect(labels.slice(0, 2)).toEqual(['id', 'name']);
    expect(labels).not.toContain('customer_id');
  });

  test('note is free text', () => {
    expect(afterTable('draft <-> customer: "customer_id = id\\ncat|')!.labels).toEqual([]);
  });

  test('class', () => {
    const { labels } = afterTable('draft <-> customer: customer_id = id {\n  class: |\n}')!;
    expect(labels[0]).toBe('many_to_one');
    expect(labels).toContain('logical_fk');
    expect(labels).not.toContain('list');
  });
});

describe('table', () => {
  test('constraints that are not used yet', () => {
    expect(inTable('  a: uuid {constraint: [|')!.labels.slice(0, 2)).toEqual(['not null', 'null']);
    const { labels, replaced } = inTable('  a: uuid {constraint: [not null; default: 1; pri|]}')!;
    expect(replaced).toBe('pri');
    expect(labels).toEqual(['primary_key', 'foreign_key', 'unique', 'check:', 'index']);
  });

  test('foreign key target', () => {
    const { labels, replaced } = inTable('  a: uuid {constraint: [null; foreign_key; cust|]}')!;
    expect(replaced).toBe('cust');
    expect(labels).toEqual(expect.arrayContaining(['customer.id', 'stock.warehouse_code', 'stock.product_id', 'document.id']));
    // Another database cannot be the target of a foreign key.
    expect(labels).not.toContain('event_log.id');
  });

  test('foreign key column', () => {
    const { labels, replaced } = inTable('  a: uuid {constraint: [null; foreign_key; customer.i|]}')!;
    expect(replaced).toBe('i');
    expect(labels[0]).toBe('id');
    expect(labels).toContain('status_id');
  });

  test('class comes from the shared styles', () => {
    expect(inTable('  class: |')!.labels).toEqual(['hypertable', 'list', 'placeholder', 'view']);
  });

  test('type: the most used first, including those with spaces', () => {
    const { labels, replaced } = inTable('  a: timestamp wi|')!;
    expect(replaced).toBe('timestamp wi');
    expect(labels[0]).toBe('uuid');
    expect(labels).toEqual(expect.arrayContaining(['timestamp with time zone', 'smallint', 'time']));
  });

  test('columns in indexes', () => {
    expect(inTable('  ux_draft: customer_id, pro|')).toMatchObject({ replaced: 'pro' });
    expect(inTable('  ix_draft: index(|)')!.labels).toEqual(['id', 'customer_id', 'warehouse_code', 'product_id']);
  });
});

test.each([
  ['comment', '  a: uuid {constraint: [null]} # Popis |'],
  ['value of default', '  a: uuid {constraint: [default: |]}'],
  ['behind the constraints', '  a: uuid {constraint: [null]} |'],
  ['column name', '  a|'],
])('nothing in %s', (_name, line) => {
  expect(inTable(line)).toBeUndefined();
});

test('nothing in diagrams and unknown files', () => {
  const position = { line: 0, character: 0 };
  expect(completionsAt(model, 'ShopDB/public/diagrams/Stock.d2', position)).toBeUndefined();
  expect(completionsAt(model, 'missing.d2', position)).toBeUndefined();
});
