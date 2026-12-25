import { basename } from 'node:path';
import { describe, expect, test } from 'vitest';
import type { D2File, Row, Token } from '../src/core/d2';
import { parseD2 } from '../src/core/parser';
import { modelD2Files, readFixture } from './fixtures';

const table = (name: string) => parseD2(readFixture(`ShopDB/public/tables/${name}.d2`));

function row(file: D2File, name: string): Row {
  const found = file.tables[0]?.rows.find(r => r.name.text === name);
  if (!found) throw new Error(`Row ${name} not found`);
  return found;
}

/** Parses a table with a single row. */
function parseRow(line: string): Row {
  const file = parseD2(`t: {\n${line}\n}`);
  expect(file.problems).toEqual([]);
  return file.tables[0]!.rows[0]!;
}

function parseEdge(header: string) {
  const file = parseD2(`${header} {\n  class: many_to_one\n}`);
  expect(file.problems).toEqual([]);
  return file.edges[0]!;
}

function allTokens(value: unknown): Token[] {
  if (typeof value !== 'object' || value === null) return [];
  const nested = Object.values(value).flatMap(allTokens);
  return 'text' in value && 'span' in value ? [value as Token, ...nested] : nested;
}

describe('made-up model', () => {
  test.each(modelD2Files())('%s', path => {
    const text = readFixture(path);
    const file = parseD2(text);
    expect(file.problems).toEqual([]);

    const isDiagram = path.includes('/diagrams/');
    expect(file.tables.map(t => t.name.text)).toEqual(isDiagram ? [] : [basename(path, '.d2')]);

    // Every token has to point at its own text.
    const lines = text.split('\n');
    for (const { text: tokenText, span } of allTokens(file)) {
      expect(lines[span.line]!.slice(span.start, span.end)).toBe(tokenText);
    }

    expect(parseD2(text.replaceAll('\n', '\r\n'))).toEqual(file);
    expect(parseD2('\uFEFF' + text)).toEqual(file);
  });
});

describe('table', () => {
  test('header, class and extent', () => {
    const file = table('customer_status');
    expect(file.imports.map(i => i.path.text)).toEqual(['../../../common/header']);
    expect(file.tables[0]).toMatchObject({
      description: { text: 'Stav odběratele' },
      shape: { text: 'sql_table' },
      class: { text: 'list' },
      startLine: 2,
      endLine: 9,
    });
    expect(table('invoice').tables[0]!.class).toBeUndefined();
  });

  test('column with a foreign key', () => {
    expect(row(table('invoice'), 'customer_id')).toMatchObject({
      kind: 'column',
      type: { text: 'uuid' },
      nullability: 'not null',
      primaryKey: false,
      foreignKey: { target: { table: { text: 'customer' }, column: { text: 'id' } } },
      description: { text: 'Odběratel; vyplněno vždy' },
    });
  });

  test('constraint after the foreign key target', () => {
    const parent = row(table('invoice'), 'parent_id');
    expect(parent.foreignKey?.target?.table.text).toBe('invoice');
    expect(parent.constraints.at(-1)?.text).toBe('deferrable initially immediate');
  });

  test('foreign key without a target', () => {
    expect(parseRow('a_id: uuid {constraint: [null; foreign_key]}').foreignKey).toEqual({ span: expect.anything() });
    expect(parseRow('a_id: uuid {constraint: [foreign_key; null]}').foreignKey).toEqual({ span: expect.anything() });
  });

  test('missing description', () => {
    expect(row(table('invoice'), 'id').description).toBeUndefined();
    expect(row(table('customer'), 'created_at').description).toBeUndefined();
  });

  test('description with special characters', () => {
    expect(row(table('invoice'), 'amount').description?.text)
      .toBe('`amount` = součet řádků; včetně DPH (21 %)');
    expect(parseRow('a: text {constraint: [null]} # Viz {constraint: [x]} a # znak').description?.text)
      .toBe('Viz {constraint: [x]} a # znak');
  });

  test('standalone comment is ignored', () => {
    const names = table('invoice').tables[0]!.rows.map(r => r.name.text);
    expect(names).not.toContain('ck_invoice_amount');
    expect(names).toHaveLength(13);
  });

  test('types with spaces, commas and parentheses', () => {
    expect(row(table('invoice'), 'paid_at').type.text).toBe('timestamp with time zone');
    expect(row(table('invoice'), 'amount').type.text).toBe('numeric(10, 2)');
  });

  test('quoted column name', () => {
    expect(row(table('customer'), 'icon').type.text).toBe('varchar(50)');
  });

  test('constraint values', () => {
    expect(row(table('invoice'), 'search').constraints.map(c => [c.key, c.value])).toEqual([
      ['computed', 'number, note'],
      ['config', 'simple'],
      ['index', 'gin'],
    ]);
    expect(row(table('invoice'), 'id').constraints[1]).toMatchObject({ key: 'default', value: 'uuid_generate_v7()' });
    expect(row(table('invoice'), 'due_month').constraints[1]?.text).toBe('due_month=year*100 + month');
    expect(parseRow(`a: text {constraint: [not null; default: 'x;]y'; check: a[1] > 0]}`).constraints.map(c => c.text))
      .toEqual(['not null', `default: 'x;]y'`, 'check: a[1] > 0']);
  });

  test('column named like a table property', () => {
    expect(parseRow('class: text {constraint: [null]}')).toMatchObject({ kind: 'column', name: { text: 'class' } });
  });

  test('indexes', () => {
    const invoice = table('invoice');
    expect(row(invoice, 'ux_invoice')).toMatchObject({ kind: 'index', unique: true, type: { text: 'customer_id, number' } });
    expect(row(invoice, 'ix_invoice_open')).toMatchObject({
      kind: 'index',
      unique: false,
      type: { text: 'index(customer_id, due_date DESC) WHERE paid_at IS NULL' },
    });
    expect(row(table('product'), 'idx_product_code')).toMatchObject({ kind: 'index', unique: true });
    expect(parseRow('named_by_library: index(a)').kind).toBe('index');
  });

  test('hypertable', () => {
    const file = parseD2(readFixture('LogDB/public/tables/event_log.d2'));
    expect(row(file, 'hypertable')).toMatchObject({
      kind: 'hypertable',
      type: { text: `by_range('timestamp', INTERVAL '1 month')` },
      description: { text: 'Dělení podle času' },
    });
  });

  test('composite primary key', () => {
    expect(table('stock').tables[0]!.rows.filter(r => r.primaryKey).map(r => r.name.text))
      .toEqual(['warehouse_code', 'product_id']);
  });
});

describe('edge', () => {
  const columns = (edge: { columns: { source: Token; target: Token }[] }) =>
    edge.columns.map(c => [c.source.text, c.target.text]);

  test('several edges to the same table and to itself', () => {
    expect(table('invoice').edges.map(e => [e.target.text, e.columns[0]?.source.text, e.class?.text])).toEqual([
      ['customer', 'customer_id', 'many_to_one'],
      ['customer', 'payer_id', 'many_to_one'],
      ['invoice', 'parent_id', 'many_to_one'],
      ['document', 'document_id', 'logical_fk'],
    ]);
  });

  test('label with a second line', () => {
    const edge = table('customer').edges[1]!;
    expect(columns(edge)).toEqual([['size_id', 'id']]);
    expect(edge.note).toBe('catalog::CompanySize');
    expect(table('invoice').edges[2]!.note).toBe('deferrable initially immediate');
  });

  test('composite foreign key', () => {
    const expected = [['warehouse_code', 'warehouse_code'], ['product_id', 'product_id']];
    const plain = table('invoice_line').edges[1]!;
    expect(columns(plain)).toEqual(expected);
    expect(plain.note).toBeUndefined();
    const cascade = table('stock_reservation').edges[0]!;
    expect(columns(cascade)).toEqual(expected);
    expect(cascade.note).toBe('ON DELETE CASCADE');
  });

  test('own arrowheads instead of a class', () => {
    const file = table('stock');
    expect(file.edges).toHaveLength(1);
    expect(file.edges[0]).toMatchObject({ startLine: 9, endLine: 16 });
    expect(file.edges[0]!.class).toBeUndefined();
  });

  test('without a body', () => {
    const file = parseD2('a <-> b: b_id = id\nc <-> d: d_id = id');
    expect(file.problems).toEqual([]);
    expect(file.edges.map(e => e.target.text)).toEqual(['b', 'd']);
  });

  test('irregular spacing', () => {
    expect(columns(parseEdge('a<->b:b_id=id'))).toEqual([['b_id', 'id']]);
  });
});

test('diagram imports', () => {
  const file = parseD2(readFixture('ShopDB/public/diagrams/Invoicing.d2'));
  expect(file.imports.map(i => i.path.text)).toEqual([
    '../../../common/header',
    '../tables/customer',
    '../tables/invoice',
    '../tables/invoice_line',
    '../tables/invoice_payment',
    '../views/invoice_summary_view',
    '../../documents/tables/document',
    '../../../common/placeholders',
  ]);
});

describe('M003', () => {
  const problemLines = (text: string) => parseD2(text).problems.map(p => p.span.line);

  test('unknown line does not affect its neighbours', () => {
    const file = parseD2('t: {\n  a: uuid\n  ???\n  b: uuid\n}\nnonsense\na <-> b: x = id');
    expect(file.problems.map(p => p.span)).toEqual([
      { line: 2, start: 2, end: 5 },
      { line: 5, start: 0, end: 8 },
    ]);
    expect(file.tables[0]!.rows.map(r => r.name.text)).toEqual(['a', 'b']);
    expect(file.edges).toHaveLength(1);
  });

  test('unknown block is reported once', () => {
    expect(problemLines('t: {\n  style: {\n    fill: red\n  }\n  a: uuid\n}')).toEqual([1]);
  });

  test.each([
    'a: uuid {constraint: [null}',
    'a: uuid {constraint: [null]',
    'a: uuid {constraint: [null',
    'a: {constraint: [null]}',
    'a:',
  ])('malformed column %s', line => {
    const file = parseD2(`t: {\n  ${line}\n  b: uuid\n}\nt <-> u: b = id`);
    expect(file.problems[0]?.span.line).toBe(1);
    expect(file.edges).toHaveLength(1);
  });

  test.each(['a <-> b {', 'a <-> b: something else {', 'a <-> b: (x, ) {'])('edge label in %s', header => {
    const file = parseD2(`${header}\n  class: many_to_one\n}`);
    expect(file.problems.map(p => p.span.line)).toEqual([0]);
    expect(file.edges[0]).toMatchObject({ columns: [], class: { text: 'many_to_one' } });
  });

  test('unknown line in an edge', () => {
    expect(problemLines('a <-> b: x = id {\n  style.stroke: red\n  ???\n}')).toEqual([1, 2]);
  });

  test('missing closing brace keeps the rest of the file', () => {
    const file = parseD2('t: {\n  a: uuid\n\nt <-> u: a = id {\n  class: many_to_one\n\nt <-> v: a = id {\n  class: inherits\n}');
    expect(file.tables[0]!.rows).toHaveLength(1);
    expect(file.edges.map(e => e.target.text)).toEqual(['u', 'v']);
    expect(file.problems.map(p => p.span.line)).toEqual([0, 3]);
  });

  test('never throws on a partially written file', () => {
    const text = readFixture('ShopDB/public/tables/invoice.d2');
    for (let end = 0; end <= text.length; end++) expect(() => parseD2(text.slice(0, end))).not.toThrow();
  });
});
