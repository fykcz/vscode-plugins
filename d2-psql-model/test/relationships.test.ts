import { beforeEach, describe, expect, test } from 'vitest';
import { checkModel } from '../src/core/checks';
import type { LineEdit } from '../src/core/documentation';
import { createEdge } from '../src/core/edges';
import { loadModel } from '../src/core/loader';
import type { Model } from '../src/core/model';
import { updateRelationships, type RelationshipHistory } from '../src/core/relationships';
import { MODEL_ROOT } from './fixtures';

const T = 'ShopDB/public/tables';
let model: Model;
beforeEach(async () => {
  model = await loadModel(MODEL_ROOT);
  for (const path of model.paths()) model.setFile(path, model.text(path)!.replaceAll('\r\n', '\n'));
});

const relation = (name: string) => model.relationAt(`${T}/${name}.d2`)!;
function change(path: string, from: string, to: string): void {
  expect(model.text(path)).toContain(from);
  model.setFile(path, model.text(path)!.replace(from, to));
}
function apply(path: string, edit: LineEdit): void {
  const lines = model.text(path)!.split('\n');
  lines.splice(edit.start, edit.end - edit.start, ...edit.lines);
  model.setFile(path, lines.join('\n'));
}
/** Updates the documentation and returns its section, which must match the edges. */
function update(name: string, history?: RelationshipHistory): string | undefined {
  const path = `${T}/${name}.md`;
  const edit = updateRelationships(model, relation(name), history);
  if (edit) apply(path, edit);
  expect(checkModel(model).filter(({ code }) => code === 'M204')).toEqual([]);
  expect(updateRelationships(model, relation(name))).toBeUndefined();
  return model.text(path)!.split('## Vztahy\n')[1];
}

const VIP = '- **customer_vip** → **[customer](./customer.md)**';
const EDGE = 'customer_vip <-> customer: customer_id = id {';

test('matching documentation is not changed', () => {
  for (const item of model.relations) expect(updateRelationships(model, item), item.path).toBeUndefined();
});

describe('edges and items', () => {
  test('new edges are placed by their order, own texts stay', () => {
    change(`${T}/customer.md`, 'přes `status_id`', 'vlastní text o `status_id`\n  a jeho pokračování');
    change(`${T}/customer.d2`, 'customer <-> catalog_item: "size', `customer <-> document: created_by = id {
  class: logical_fk
}

customer <-> catalog_item: "size`);
    expect(update('customer')).toBe(`
- **customer** → **[customer_status](./customer_status.md)**: vlastní text o \`status_id\`
  a jeho pokračování
- **customer** → **[document](../../documents/tables/document.md)** (schéma \`documents\`): \`created_by\` = \`id\` (logická vazba, bez fyzického cizího klíče)
- **customer** → **[catalog_item](./catalog_item.md)**: přes \`size_id\` (catalog::CompanySize)
`);
  });

  test('item of a cancelled edge is removed and comes back with its text', () => {
    const history: RelationshipHistory = { previous: relation('customer').file.edges, removed: [] };
    const block = '\ncustomer <-> customer_status: status_id = id {\n  class: many_to_one\n}\n';
    change(`${T}/customer.d2`, block, '');
    expect(update('customer', history)).toBe('\n- **customer** → **[catalog_item](./catalog_item.md)**: přes `size_id` (catalog::CompanySize)\n');
    model.setFile(`${T}/customer.d2`, model.text(`${T}/customer.d2`)! + block);
    expect(update('customer', history)).toMatch(/→ \*\*\[customer_status\]\(.*přes `status_id`\n$/);
  });

  test('one of two edges to the same table', () => {
    const history: RelationshipHistory = { previous: relation('invoice').file.edges, removed: [] };
    change(`${T}/invoice.d2`, 'invoice <-> customer: payer_id = id {\n  class: many_to_one\n}\n', '');
    const section = update('invoice', history)!;
    expect(section).toContain('přes `customer_id`');
    expect(section).not.toContain('payer_id');
  });

  test('generated item follows its edge, own text of a renamed column stays', () => {
    change(`${T}/customer_vip.md`, 'přes `customer_id`', '`customer_id` = `id`');
    change(`${T}/customer_vip.d2`, EDGE, 'customer_vip <-> customer: owner_id = id {');
    expect(update('customer_vip')).toBe(`\n${VIP}: \`owner_id\` = \`id\`\n`);
    change(`${T}/customer_vip.md`, '`owner_id` = `id`', 'vlastní text');
    change(`${T}/customer_vip.d2`, 'owner_id = id {', 'other_id = id {');
    expect(update('customer_vip')).toBe(`\n${VIP}: vlastní text\n`);
  });

  test('text similar to the generated one stays, a changed note is taken over', () => {
    change(`${T}/customer_vip.md`, 'přes `customer_id`', '`customer_id` = `customer.id`');
    const history = (): RelationshipHistory => ({ previous: relation('customer_vip').file.edges, removed: [] });
    expect(updateRelationships(model, relation('customer_vip'), history())).toBeUndefined();
    change(`${T}/customer_vip.md`, '`customer.id`', '`id`');
    const before = history();
    change(`${T}/customer_vip.d2`, 'customer_id = id {', '"customer_id = id\\ndeferrable" {');
    expect(update('customer_vip', before)).toBe(`\n${VIP}: \`customer_id\` = \`id\` (\`deferrable\`)\n`);
  });

  test('nothing changes when a target is not known', () => {
    change(`${T}/customer_vip.d2`, 'customer_vip <-> customer:', 'customer_vip <-> cust:');
    expect(updateRelationships(model, relation('customer_vip'))).toBeUndefined();
  });
});

describe('section', () => {
  const SECTION = `\n## Vztahy\n\n${VIP}: přes \`customer_id\`\n`;

  test('missing one is created at the end, with composite keys and notes', () => {
    change(`${T}/customer_vip.md`, SECTION, '');
    expect(update('customer_vip')).toBe(`\n${VIP}: \`customer_id\` = \`id\`\n`);
    expect(model.text(`${T}/customer_vip.md`)).toMatch(/\S\n\n## Vztahy\n/);
    const path = `${T}/stock_reservation.md`;
    model.setFile(path, model.text(path)!.split('\n## Vztahy')[0]!);
    expect(update('stock_reservation')).toContain('**[stock](./stock.md)**: (`warehouse_code`, `product_id`)');
  });

  test('is removed with the last edge, its other content stays', () => {
    const start = model.text(`${T}/customer_vip.d2`)!.indexOf(EDGE);
    model.setFile(`${T}/customer_vip.d2`, model.text(`${T}/customer_vip.d2`)!.slice(0, start));
    const original = model.text(`${T}/customer_vip.md`)!;
    update('customer_vip');
    expect(model.text(`${T}/customer_vip.md`)).toBe(original.replace(SECTION, ''));
    model.setFile(`${T}/customer_vip.md`, `${original}\nPoznámka.\n`);
    expect(update('customer_vip')).toContain('Poznámka.');
  });

  test('table is converted to a list and its own texts are kept', () => {
    const table = (note: string) => `| Tabulka | Sloupec | Vazba |\n|---|---|---|\n| [customer](./customer.md) | customer_id | ${note} |`;
    change(`${T}/customer_vip.md`, `${VIP}: přes \`customer_id\``, table('`customer_id` → `customer.id`'));
    expect(update('customer_vip')).toBe(`\n${VIP}: \`customer_id\` = \`id\`\n`);
    change(`${T}/customer_vip.md`, `${VIP}: \`customer_id\` = \`id\``, table('Vlastní text'));
    expect(update('customer_vip')).toBe(`\n${VIP}: \`customer_id\` = \`id\`; Vlastní text\n`);
  });

  test('table about something else stays', () => {
    change(`${T}/customer_vip.md`, `${VIP}: přes \`customer_id\``, '| A | B |\n|---|---|\n| [product](./product.md) | x |');
    expect(updateRelationships(model, relation('customer_vip'))).toBeUndefined();
  });
});

describe('edge for a foreign key', () => {
  const D2 = `${T}/product.d2`;
  const create = (columns: string, name: string) => {
    change(D2, '  weight:', `${columns}\n  weight:`);
    const item = relation('product');
    const edit = createEdge(model, item, item.table!.rows.find(row => row.name.text === name)!);
    if (edit) {
      apply(D2, edit);
      expect(relation('product').file.problems).toEqual([]);
      expect(checkModel(model).filter(({ code }) => code === 'M104')).toEqual([]);
    }
    return edit?.lines.slice(1).join('\n');
  };

  test('classes', () => {
    expect(create('  a_id: uuid {constraint: [null; foreign_key; customer.id]}', 'a_id'))
      .toBe('product <-> customer: a_id = id {\n  class: many_to_one\n}');
    expect(create('  b_id: uuid {constraint: [not null; unique; foreign_key; customer.id]}', 'b_id')).toContain('class: one_to_one_opt');
    expect(create('  c_id: uuid {constraint: [null; foreign_key; catalog_item.id]}', 'c_id')).toContain('class: link_to_list_item');
  });

  test('composite key', () => {
    expect(create('  warehouse_code: varchar(10) {constraint: [null; foreign_key; stock.warehouse_code]}\n'
      + '  product_id: uuid {constraint: [null; foreign_key; stock.product_id]}', 'product_id'))
      .toBe('product <-> stock: (warehouse_code, product_id) {\n  class: many_to_one\n}');
  });

  test('unknown target', () => {
    expect(create('  a_id: uuid {constraint: [null; foreign_key; missing.id]}', 'a_id')).toBeUndefined();
  });
});

test.each(['foreign_key: customer.id', 'foreign_key customer.id', 'foreign_key:"customer".id'])('missing semicolon: %s', text => {
  change(`${T}/customer_vip.d2`, 'foreign_key; customer.id', text);
  const findings = checkModel(model).filter(({ path }) => path === `${T}/customer_vip.d2`);
  expect(findings.map(({ code, message }) => [code, message]))
    .toEqual([['M106', 'Write a semicolon after "foreign_key": "foreign_key; customer.id"']]);
});
