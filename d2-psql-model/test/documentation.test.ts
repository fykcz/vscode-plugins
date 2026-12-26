import { beforeEach, describe, expect, test } from 'vitest';
import { checkModel } from '../src/core/checks';
import { updateColumns, type History } from '../src/core/documentation';
import { loadModel } from '../src/core/loader';
import type { Model } from '../src/core/model';
import { MODEL_ROOT } from './fixtures';

const T = 'ShopDB/public/tables';
let model: Model;
beforeEach(async () => {
  model = await loadModel(MODEL_ROOT);
  for (const path of model.paths()) model.setFile(path, model.text(path)!.replaceAll('\r\n', '\n'));
});

function change(path: string, ...replacements: [from: string, to: string][]): void {
  let text = model.text(path)!;
  for (const [from, to] of replacements) {
    expect(text).toContain(from);
    text = text.replace(from, to);
  }
  model.setFile(path, text);
}

/** Applies the update and returns removed (-) and added (+) lines. The result must have no findings about columns. */
function update(name: string, history?: History): string[] {
  const path = `${T}/${name}.md`;
  const relation = model.relationAt(`${T}/${name}.d2`)!;
  const edit = updateColumns(model, relation, history);
  if (!edit) return [];
  const lines = model.text(path)!.split('\n');
  const removed = lines.splice(edit.start, edit.end - edit.start, ...edit.lines);
  model.setFile(path, lines.join('\n'));
  expect(checkModel(model).filter(f => /^M20[23]$/.test(f.code))).toEqual([]);
  expect(updateColumns(model, relation)).toBeUndefined();
  return [
    ...removed.filter(line => !edit.lines.includes(line)).map(line => `- ${line}`),
    ...edit.lines.filter(line => !removed.includes(line)).map(line => `+ ${line}`),
  ];
}

test('matching documentation is not changed', () => {
  for (const relation of model.relations) expect(updateColumns(model, relation), relation.path).toBeUndefined();
});

describe('existing rows', () => {
  test('only the wrong part changes, the description stays', () => {
    change(`${T}/invoice.md`,
      ['| amount | numeric(10, 2) | not null, default: 0.00, check: amount >= 0 | `amount` = součet', '| **amount** | `integer` | NULL; výchozí 0 | Vlastní popis']);
    expect(update('invoice')).toEqual([
      '- | **amount** | `integer` | NULL; výchozí 0 | Vlastní popis řádků; včetně DPH (21 %) |',
      '+ | **amount** | `numeric(10, 2)` | not null; výchozí 0 | Vlastní popis řádků; včetně DPH (21 %) |',
    ]);
  });

  test('missing nullability is added', () => {
    change(`${T}/product.md`, ['| double precision | null |', '| double precision |  |']);
    expect(update('product')).toEqual([
      '- | weight | double precision |  | Hmotnost v kg |',
      '+ | weight | double precision | null | Hmotnost v kg |',
    ]);
  });

  test('order follows D2', () => {
    const line = '| weight | double precision | null | Hmotnost v kg |\n';
    change(`${T}/product.md`, [line, ''], ['| code |', `${line}| code |`]);
    expect(update('product')).toEqual([]);
    expect(model.text(`${T}/product.md`)).toContain(`${line}| idx_product_code`);
  });

  test('extra and duplicate rows are removed', () => {
    change(`${T}/product.md`, ['| weight |', '| color | text | null | Barva |\n| code | text | null | Znovu |\n| weight |']);
    expect(update('product')).toEqual(['- | color | text | null | Barva |', '- | code | text | null | Znovu |']);
  });
});

describe('new rows', () => {
  test('description comes from D2', () => {
    change(`${T}/product.d2`, ['  weight:', '  vendor_id: uuid {constraint: [null; foreign_key; customer.id; deferrable]} # Dodavatel | výrobce\n  weight:']);
    expect(update('product')).toEqual(['+ | vendor_id | uuid | null, foreign_key (`customer.id`), deferrable | Dodavatel \\| výrobce |']);
  });

  test('usual columns and indexes without a comment', () => {
    change(`${T}/product.d2`, ['  idx_product_code:', `  created_at: timestamp with time zone {constraint: [not null; default: now()]}
  rating: integer {constraint: [null; check: rating > 0]}
  ix_product: index(code, name)
  ux_product: code, name {constraint: [unique]}
  idx_product_code:`]);
    expect(update('product')).toEqual([
      '+ | created_at | timestamp with time zone | not null, default: `now()` | Datum a čas vytvoření záznamu |',
      '+ | rating | integer | null, check: `rating > 0` |  |',
      '+ | ix_product | index(code, name) |  | Neunikátní index |',
      '+ | ux_product | code, name | unique | Unikátní index |',
    ]);
  });

  test('JSON column has a link to its schema', () => {
    change(`${T}/customer.md`, [model.text(`${T}/customer.md`)!.split('\n').find(line => line.startsWith('| settings'))! + '\n', '']);
    expect(update('customer')).toEqual([
      '+ | settings | jsonb | null | Nastavení odběratele; viz [JSON schéma](../json-schemes/customer.settings.schema.md) |',
    ]);
  });
});

describe('renamed column', () => {
  test('keeps its documentation', () => {
    change(`${T}/product.d2`, ['  weight:', '  net_weight:']);
    change(`${T}/product.md`, ['Hmotnost v kg', 'Podrobný popis hmotnosti']);
    expect(update('product')).toEqual([
      '- | weight | double precision | null | Podrobný popis hmotnosti |',
      '+ | net_weight | double precision | null | Podrobný popis hmotnosti |',
    ]);
  });

  test('is not guessed when the type differs or more columns were added', () => {
    change(`${T}/product.d2`, ['  weight: double precision', '  color: text']);
    expect(update('product')).toContain('+ | color | text | null | Hmotnost v kg |');
    change(`${T}/customer.d2`, ['  size_id: uuid', '  extra_id: uuid {constraint: [null]} # Nový\n  volume_id: uuid']);
    change(`${T}/customer.md`, ['| Velikost firmy |', '| Podrobný popis |']);
    expect(update('customer').filter(line => line.includes('Podrobný'))).toEqual([expect.stringMatching(/^- /)]);
  });
});

describe('missing section', () => {
  test('is created before the first one', () => {
    const text = model.text(`${T}/product.md`)!;
    const from = text.indexOf('## Sloupce');
    model.setFile(`${T}/product.md`, text.slice(0, from) + text.slice(text.indexOf('## Účel')));
    const added = update('product');
    expect(added.slice(0, 3)).toEqual(['+ ## Sloupce', '+ ', '+ | Sloupec | Typ | Omezení | Popis |']);
    expect(model.text(`${T}/product.md`)).toMatch(/\|\n\n## Účel/);
  });

  test('is created in a document without sections, and the table in an empty section', () => {
    model.setFile(`${T}/product.md`, '# product\n\nZboží.');
    expect(update('product').length).toBeGreaterThan(5);
    model.setFile(`${T}/product.md`, '# product\n\n## Sloupce\n\n## Účel\n');
    expect(update('product').length).toBeGreaterThan(5);
  });
});

describe('with the previous version of the table', () => {
  const D2 = `${T}/product.d2`;
  const history = (): History => ({ previous: model.relationAt(D2)!.table, removed: new Map() });
  const COLUMN = '  color: text {constraint: [null]} # Barva\n';
  const add = () => {
    change(D2, ['  weight:', `${COLUMN}  weight:`]);
    update('product');
  };

  test('description copied from D2 follows it, also when it is removed', () => {
    add();
    let before = history();
    change(D2, ['# Barva', '# Odstín | tón']);
    expect(update('product', before)[1]).toBe('+ | color | text | null | Odstín \\| tón |');
    before = history();
    change(D2, [' # Odstín | tón', '']);
    expect(update('product', before)[1]).toBe('+ | color | text | null |  |');
    before = history();
    change(D2, ['  color: text {constraint: [null]}', COLUMN.trimEnd()]);
    expect(update('product', before)[1]).toBe('+ | color | text | null | Barva |');
  });

  test('own description stays, a note behind the copied one too', () => {
    add();
    change(`${T}/product.md`, ['| Barva |', '| Barva podle vzorníku |']);
    let before = history();
    change(D2, ['# Barva', '# Odstín']);
    expect(update('product', before)).toEqual([]);
    change(`${T}/product.md`, ['| Barva podle vzorníku |', '| Odstín; viz [vzorník](./a.md) |']);
    before = history();
    change(D2, ['# Odstín', '# Barva']);
    expect(update('product', before)[1]).toBe('+ | color | text | null | Barva; viz [vzorník](./a.md) |');
  });

  test('changed constraints are taken over', () => {
    add();
    const before = history();
    change(D2, ['color: text {constraint: [null]}', 'color: uuid {constraint: [not null; foreign_key; customer.id]}']);
    expect(update('product', before)[1]).toBe('+ | color | uuid | not null, foreign_key (`customer.id`) | Barva |');
  });

  test('renamed column with a changed comment', () => {
    add();
    const before = history();
    change(D2, ['color: text {constraint: [null]} # Barva', 'shade: text {constraint: [null]} # Odstín']);
    expect(update('product', before)[1]).toBe('+ | shade | text | null | Odstín |');
  });

  test('column that returns has its documentation back', () => {
    add();
    change(`${T}/product.md`, ['| Barva |', '| Barva podle vzorníku |']);
    const { removed } = history();
    let previous = model.relationAt(D2)!.table;
    change(D2, [COLUMN, '']);
    expect(update('product', { previous, removed })).toEqual(['- | color | text | null | Barva podle vzorníku |']);
    previous = model.relationAt(D2)!.table;
    change(D2, ['  weight:', `${COLUMN}  weight:`]);
    expect(update('product', { previous, removed })).toEqual(['+ | color | text | null | Barva podle vzorníku |']);
  });
});

test('missing description is filled in', () => {
  change(`${T}/product.md`, ['| Hmotnost v kg |', '|  |']);
  expect(update('product')[1]).toMatch(/\| Hmotnost v kg \|$/);
});
