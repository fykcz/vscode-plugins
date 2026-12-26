import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, test } from 'vitest';
import { checkModel } from '../src/core/checks';
import { loadModel } from '../src/core/loader';
import type { Model } from '../src/core/model';
import { codeMentions, planRename, validateRename } from '../src/core/rename';
import { MODEL_ROOT } from './fixtures';

const T = 'ShopDB/public/tables';
let model: Model;
let texts: Map<string, string>;
beforeEach(async () => {
  model = await loadModel(MODEL_ROOT);
  texts = new Map(model.paths().map(path => [path, model.text(path)!]));
  for (const path of ['README.md', 'AGENTS.md']) texts.set(path, readFileSync(join(MODEL_ROOT, path), 'utf8'));
});

const documents = () => new Map([...texts].filter(([path]) => path.endsWith('.md')));
const set = (path: string, text: string) => { texts.set(path, text); model.setFile(path, text); };
const change = (path: string, from: string, to: string) => {
  expect(texts.get(path)).toContain(from);
  set(path, texts.get(path)!.replace(from, to));
};

/** Applies the renaming without the unconfirmed changes. */
function rename(path: string, name: string) {
  const plan = planRename(model, model.relationAt(path)!, name, documents());
  const byPosition = [...plan.changes].sort((a, b) => b.span.line - a.span.line || b.span.start - a.span.start);
  const keys = plan.changes.map(({ path, span }) => `${path}:${span.line}:${span.start}`);
  expect(new Set(keys).size).toBe(keys.length);
  for (const { path, span, text } of byPosition.filter(({ kind }) => kind === 'model')) {
    const parts = texts.get(path)!.split(/(\r\n|\n)/);
    const line = parts[span.line * 2]!;
    parts[span.line * 2] = line.slice(0, span.start) + text + line.slice(span.end);
    set(path, parts.join(''));
  }
  for (const { from, to } of plan.files) {
    const text = texts.get(from)!;
    texts.delete(from);
    model.removeFile(from);
    set(to, text);
  }
  return plan;
}

test('every table and view can be renamed there and back', () => {
  const original = new Map(texts);
  for (const { path, name, kind } of [...model.relations]) {
    const newName = kind === 'view' ? 'renamed_view' : 'renamed';
    const newPath = path.replace(`${name}.d2`, `${newName}.d2`);
    rename(path, newName);
    expect(checkModel(model), name).toEqual([]);
    expect(model.resolve(name, { database: 'ShopDB', schema: 'public' }), name).toEqual([]);
    rename(newPath, name);
    expect(new Map([...texts].sort()), name).toEqual(new Map([...original].sort()));
  }
});

test('table with JSON files, references and imports from another database', () => {
  const { files } = rename(`${T}/customer.d2`, 'client');
  expect(files.map(({ to }) => to)).toEqual([
    `${T}/client.d2`, `${T}/client.md`,
    'ShopDB/public/json-schemes/client.settings.schema.json', 'ShopDB/public/json-schemes/client.settings.schema.md',
  ]);
  expect(texts.get('LogDB/public/tables/event_log.d2')).toContain('event_log <-> client: customer_id = id');
  expect(texts.get('LogDB/public/diagrams/Events.d2')).toContain('...@../../../ShopDB/public/tables/client');
  expect(texts.get(`${T}/invoice.d2`)).toContain('customer_id: uuid {constraint: [not null; foreign_key; client.id]}');
  expect(texts.get(`${T}/invoice.md`)).toContain('foreign_key (client.id) | Odběratel');
  expect(texts.get(`${T}/client.md`)).toContain('- **client** → **[customer_status](./customer_status.md)**');
  expect(texts.get('ShopDB/public/json-schemes/client.settings.schema.md')).toContain('# client settings schema');
  expect(texts.get('ShopDB/public/README.md')).toContain('| [client](./tables/client.md) | Odběratel zboží |');
  expect(texts.get('ShopDB/public/README.md')).toContain('[customer_vip](./tables/customer_vip.md)');
});

test('indexes with the name of the table', () => {
  rename(`${T}/invoice.d2`, 'bill');
  for (const extension of ['d2', 'md']) {
    expect(texts.get(`${T}/bill.${extension}`)).toMatch(/ux_bill\b/);
    expect(texts.get(`${T}/bill.${extension}`)).toMatch(/ix_bill_open\b/);
  }
});

test('seed and JSON schemas', () => {
  const schema = 'ShopDB/public/json-schemes/customer.settings.schema.json';
  set(schema, '{\n  "$id": "https://x.cz/customer.settings.schema.json",\n  "title": "customer.settings",\n  "description": "customer"\n}\n');
  set('ShopDB/public/json-schemes/product.x.schema.json', '{ "$ref": "./customer.settings.schema.json#/a", "title": "customer" }');
  rename(`${T}/customer.d2`, 'client');
  expect(texts.get(schema.replace('customer', 'client')))
    .toBe('{\n  "$id": "https://x.cz/client.settings.schema.json",\n  "title": "client.settings",\n  "description": "customer"\n}\n');
  expect(texts.get('ShopDB/public/json-schemes/product.x.schema.json'))
    .toBe('{ "$ref": "./client.settings.schema.json#/a", "title": "customer" }');
  rename(`${T}/customer_status.d2`, 'client_status');
  expect(texts.get('ShopDB/public/seeds/client_status.json')).toContain('"name": "client_status"');
});

describe('mentions in documentation', () => {
  beforeEach(() => set(`${T}/product.md`, `${texts.get(`${T}/product.md`)!}
Text customer, customer_id a \`customer.id\`, viz [popis customer](./customer.md) a [customer](https://x.cz/customer).

\`\`\`sql
SELECT * FROM customer;
\`\`\`
`));

  test('text and code blocks have to be confirmed', () => {
    const { changes } = planRename(model, model.relationAt(`${T}/customer.d2`)!, 'client', documents());
    const own = changes.filter(({ path }) => path === `${T}/product.md`).map(({ kind, span }) =>
      `${kind}: ${texts.get(`${T}/product.md`)!.split(/\r?\n/)[span.line]!.slice(Math.max(0, span.start - 6), span.end)}`);
    expect(own.sort()).toEqual([
      'code block:  FROM customer', 'model: er](./customer', 'text: Text customer', 'text: d) a [customer', 'text: popis customer',
    ]);
  });

  test('inline code is listed only', () => {
    change('README.md', texts.get('README.md')!.split('\n')[0]!, '# X `customer` a `a` customer `b`');
    expect(codeMentions('customer', documents()).map(({ path, span }) =>
      `${path}: ${texts.get(path)!.split(/\r?\n/)[span.line]!.slice(span.start - 3, span.end + 1)}`).sort())
      .toEqual([
        'README.md: X `customer`',
        'ShopDB/public/json-schemes/customer.settings.schema.md: e `customer`',
        `${T}/product.md: a \`customer.`,
      ]);
  });

  test('document outside the index has its links changed', () => {
    set('README.md', '# Model\n\n[`customer`](./ShopDB/public/tables/customer.md#sloupce)\n');
    rename(`${T}/customer.d2`, 'client');
    expect(texts.get('README.md')).toBe('# Model\n\n[`client`](./ShopDB/public/tables/client.md#sloupce)\n');
  });
});

describe('new name', () => {
  const validate = (path: string, name: string) => validateRename(model, model.relationAt(path)!, name);

  test('has to be valid and free', () => {
    expect(validate(`${T}/customer.d2`, 'client')).toBeUndefined();
    expect(validate(`${T}/customer.d2`, 'customer')).toBeUndefined();
    for (const name of ['', 'Client', 'product', 'invoice_summary_view']) expect(validate(`${T}/customer.d2`, name), name).toBeDefined();
    expect(validate('ShopDB/public/views/invoice_summary_view.d2', 'summary')).toBeDefined();
    set('ShopDB/public/seeds/client.json', '{}');
    expect(validate(`${T}/customer_status.d2`, 'client')).toMatch(/already exists/);
  });

  test('must not redirect references of a namesake', () => {
    // event_log in LogDB refers to customer, which would be found in LogDB first.
    expect(validate('LogDB/public/tables/event_log.d2', 'customer')).toMatch(/ambiguous/);
    // invoice refers to document, but product in its own schema would be nearer.
    expect(validate('ShopDB/documents/tables/document.d2', 'product')).toMatch(/ambiguous/);
    // Nothing refers to document_content, and references to product keep their nearest table.
    expect(validate('ShopDB/documents/tables/document_content.d2', 'product')).toBeUndefined();
  });
});
