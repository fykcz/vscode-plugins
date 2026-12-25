import { beforeAll, describe, expect, test } from 'vitest';
import { CHECKS, checkModel, parseCheckSettings, type CheckCode, type CheckSettings } from '../src/core/checks';
import { loadModel } from '../src/core/loader';
import { Model } from '../src/core/model';
import packageJson from '../package.json';
import { MODEL_ROOT } from './fixtures';

let original: Model;
beforeAll(async () => { original = await loadModel(MODEL_ROOT); });

/** Content of a changed file, `null` for a deleted one, or replacements of text that must exist. */
type Change = string | null | [from: string, to: string][];

function check(changes: Record<string, Change>, settings?: CheckSettings) {
  const model = new Model();
  for (const path of original.paths()) model.setFile(path, original.text(path)!.replaceAll('\r\n', '\n'));
  for (const [path, change] of Object.entries(changes)) {
    if (change === null) {
      expect(model.has(path)).toBe(true);
      model.removeFile(path);
    } else if (typeof change === 'string') {
      model.setFile(path, change);
    } else {
      let text = model.text(path)!;
      for (const [from, to] of change) {
        expect(text, path).toContain(from);
        text = text.replace(from, to);
      }
      model.setFile(path, text);
    }
  }
  return checkModel(model, settings).map(f => ({
    code: f.code,
    at: `${f.path}:${f.span.line + 1}`,
    text: model.text(f.path)!.split('\n')[f.span.line]!.slice(f.span.start, f.span.end),
    message: f.message,
    severity: f.severity,
  }));
}

/** Findings as `code text`, where text is the marked part of the file. */
const found = (changes: Record<string, Change>) => check(changes).map(f => `${f.code} ${f.text}`);

const T = 'ShopDB/public/tables';
const V = 'ShopDB/public/views';
const D = 'ShopDB/public/diagrams';
const README = 'ShopDB/public/README.md';
const SEED = 'ShopDB/public/seeds/customer_status.json';

test('the made-up model has no findings', () => {
  expect(check({})).toEqual([]);
});

interface Case {
  /** Changes that must produce exactly these findings. */
  bad: [name: string, changes: Record<string, Change>, expected: string[]][];
  /** Similar changes that must not produce any. */
  good: [name: string, changes: Record<string, Change>][];
}

const cases: Record<CheckCode, Case> = {
  M001: {
    bad: [
      ['different name', { [`${T}/product.d2`]: [['product: {', 'products: {']] }, ['M001 products']],
      ['no table', { [`${T}/customer_vip.d2`]: '...@../../../common/header\n' }, ['M001 ', 'M204 [customer](./customer.md)']],
      ['second table', { [`${T}/product.d2`]: [['product: {', 'other: {\n  a: uuid {constraint: [null]}\n}\nproduct: {']] }, ['M001 other']],
    ],
    good: [['quoted name', { [`${T}/product.d2`]: [['product: {', '"product": {']] }]],
  },
  M002: {
    bad: [
      ['diagram', { [`${D}/Stock.d2`]: [['...@../tables/product\n', '...@../tables/product\n...@../tables/missing\n']] }, ['M002 ../tables/missing']],
      ['header', { [`${T}/product.d2`]: [['common/header', 'common/heading']] }, ['M002 ../../../common/heading', 'M004 ']],
      ['common file', { 'common/header.d2': [['./styles', './style']] }, ['M002 ./style']],
    ],
    good: [['with extension', { [`${D}/Stock.d2`]: [['tables/product', 'tables/product.d2']] }]],
  },
  M003: {
    bad: [
      ['table', { [`${T}/product.d2`]: [['  weight:', '  ???\n  weight:']] }, ['M003 ???']],
      ['diagram', { [`${D}/Stock.d2`]: [['# Tabulky', 'tabulky']] }, ['M003 tabulky']],
    ],
    good: [['comment', { [`${T}/product.d2`]: [['  weight:', '  # ???\n  weight:']] }]],
  },
  M004: {
    bad: [
      ['missing in a table', { [`${T}/product.d2`]: [['...@../../../common/header\n', '']] }, ['M004 ']],
      ['missing in a view', { [`${V}/invoice_summary_view.d2`]: [['...@../../../common/header\n', '']] }, ['M004 ']],
      ['missing in a diagram', { [`${D}/Stock.d2`]: [['...@../../../common/header\n', '']] }, ['M004 ']],
      ['not the first import', { [`${D}/Stock.d2`]: [['...@../../../common/header\n', ''], ['...@../tables/product\n', '...@../tables/product\n...@../../../common/header\n']] }, ['M004 ../../../common/header']],
      ['behind the table', { [`${T}/product.d2`]: [['...@../../../common/header\n', ''], ['index(weight)\n}', 'index(weight)\n}\n...@../../../common/header']] }, ['M004 ../../../common/header']],
    ],
    good: [['comment before', { [`${T}/product.d2`]: [['...@../../../common/header', '# Zboží\n\n...@../../../common/header']] }]],
  },
  M101: {
    bad: [
      ['missing table', { [`${T}/invoice.d2`]: [['<-> document:', '<-> documents:']] }, ['M101 documents', 'M204 [document](../../documents/tables/document.md)']],
      ['ambiguous table', {
        'LogDB/public/tables/event_log.d2': [['<-> invoice:', '<-> document:']],
        'ShopDB/archive/tables/document.d2': '...@../../../common/header\ndocument: {\n  id: uuid {constraint: [not null]}\n}',
        'ShopDB/archive/tables/document.md': '# document\n\n## Sloupce\n\n| Sloupec | Typ | Omezení |\n|--|--|--|\n| id | uuid | not null |\n',
        'ShopDB/archive/README.md': '# archive\n\n## Tabulky\n\n- [document](./tables/document.md)\n',
        'LogDB/public/tables/event_log.md': [['**[invoice](../../../ShopDB/public/tables/invoice.md)**', '**[document](../../../ShopDB/archive/tables/document.md)**']],
        [`${T}/invoice.d2`]: [['invoice <-> document: document_id = id {\n  class: logical_fk\n}\n', '']],
        [`${T}/invoice.md`]: [['- **invoice** → **[document](../../documents/tables/document.md)**: přes `document_id`\n', '']],
      }, ['M101 document']],
    ],
    good: [['same name in another database', {
      'LogDB/public/tables/product.d2': '...@../../../common/header\nproduct: {\n  id: uuid {constraint: [not null]}\n}',
      'LogDB/public/tables/product.md': '# product\n\n## Sloupce\n\n| Sloupec | Typ | Omezení |\n|--|--|--|\n| id | uuid | not null |\n',
      'LogDB/public/README.md': [['| [event_log]', '| [product](./tables/product.md) | X |\n| [event_log]']],
    }]],
  },
  M102: {
    bad: [['foreign edge', { [`${T}/product.d2`]: [['idx_product_weight: index(weight)\n}', 'idx_product_weight: index(weight)\n}\nstock <-> product: product_id = id']] }, ['M102 stock', 'M204 product']]],
    good: [['edge to itself', {
      [`${T}/product.d2`]: [['  weight:', '  parent_id: uuid {constraint: [null; foreign_key; product.id]}\n  weight:'], ['index(weight)\n}', 'index(weight)\n}\nproduct <-> product: parent_id = id']],
      [`${T}/product.md`]: [['| weight |', '| parent_id | uuid | null | X |\n| weight |'], ['## Účel', '## Vztahy\n\n- **product** → **[product](./product.md)**: X\n\n## Účel']],
    }]],
  },
  M103: {
    bad: [
      ['source column', { [`${T}/invoice.d2`]: [['document_id = id', 'documents_id = id']] }, ['M103 documents_id']],
      ['target column', { [`${T}/invoice.d2`]: [['document_id = id', 'document_id = uid']] }, ['M103 uid']],
      ['index is not a column', { [`${T}/invoice.d2`]: [['document_id = id', 'ux_invoice = id']] }, ['M103 ux_invoice']],
    ],
    good: [['quoted label', { [`${T}/invoice.d2`]: [['document_id = id', '"document_id = id"']] }]],
  },
  M104: {
    bad: [
      ['no edge', {
        [`${T}/customer_vip.d2`]: [['customer_vip <-> customer: customer_id = id {\n  class: inherits\n}', '']],
        [`${T}/customer_vip.md`]: [['- **customer_vip** → **[customer](./customer.md)**: přes `customer_id`', '']],
      }, ['M104 foreign_key']],
      ['only a logical edge', { [`${T}/customer_vip.d2`]: [['class: inherits', 'class: logical_fk']] }, ['M104 foreign_key']],
    ],
    good: [['own arrowheads', { [`${T}/customer_vip.d2`]: [['class: inherits', 'source-arrowhead: 1 {\n    shape: cf-one\n  }']] }]],
  },
  M105: {
    bad: [['physical edge', { [`${T}/invoice.d2`]: [['class: logical_fk', 'class: many_to_one']] }, ['M105 document_id']]],
    good: [['logical edge', { [`${T}/invoice.d2`]: [['class: logical_fk', 'class: logical_fk_one']] }]],
  },
  M106: {
    bad: [
      ['no target', { [`${T}/customer_vip.d2`]: [['foreign_key; customer.id', 'foreign_key']] }, ['M106 foreign_key']],
      ['missing table', { [`${T}/customer_vip.d2`]: [['; customer.id', '; customers.id']] }, ['M106 customers.id']],
      ['missing column', { [`${T}/customer_vip.d2`]: [['; customer.id', '; customer.uid']] }, ['M106 customer.uid']],
      ['different from the edge', { [`${T}/customer_vip.d2`]: [['; customer.id', '; product.id']] }, ['M106 product.id']],
    ],
    good: [['another constraint behind', { [`${T}/customer_vip.d2`]: [['; customer.id', '; customer.id; deferrable']] }]],
  },
  M201: {
    bad: [
      ['table', { [`${T}/product.md`]: null }, ['M201 product']],
      ['view', { [`${V}/invoice_summary_view.md`]: null }, ['M201 invoice_summary_view']],
    ],
    good: [['minimal documentation', { [`${T}/product.md`]: [['## Účel', '## Poznámky']] }]],
  },
  M202: {
    bad: [
      ['missing column', { [`${T}/product.md`]: [['| weight | double precision | null | Hmotnost v kg |\n', '']] }, ['M202 | Sloupec | Typ | Omezení | Popis |']],
      ['extra column', { [`${T}/product.md`]: [['| weight |', '| color | text | null | X |\n| weight |']] }, ['M202 color']],
      ['duplicate column', { [`${T}/product.md`]: [['| weight |', '| code | varchar(20) | not null | X |\n| weight |']] }, ['M202 code']],
      ['order', { [`${T}/product.d2`]: [['  weight: double precision {constraint: [null]} # Hmotnost v kg\n', ''], ['  code:', '  weight: double precision {constraint: [null]}\n  code:']] }, ['M202 code']],
      ['missing section', { [`${T}/product.md`]: [['## Sloupce', '## Columns']] }, ['M202 product']],
    ],
    good: [['formatted name', { [`${T}/product.md`]: [['| weight |', '| `weight` |'], ['| code |', '| **code** |']] }]],
  },
  M203: {
    bad: [
      ['type', { [`${T}/product.md`]: [['| varchar(20) |', '| varchar(30) |']] }, ['M203 varchar(30)']],
      ['nullability', { [`${T}/product.md`]: [['| double precision | null |', '| double precision | not null |']] }, ['M203 not null']],
      ['missing nullability', { [`${T}/product.md`]: [['| double precision | null |', '| double precision | default: null |']] }, ['M203 default: null']],
    ],
    good: [
      ['spaces in the type', { [`${T}/invoice.md`]: [['numeric(10, 2)', 'numeric(10,2)']] }],
      ['other constraints', { [`${T}/invoice.md`]: [['not null, default: 0.00, check: amount >= 0', 'NOT NULL; výchozí 0']] }],
    ],
  },
  M204: {
    bad: [
      ['missing', { [`${T}/invoice.md`]: [['- **invoice** → **[document](../../documents/tables/document.md)**: přes `document_id`\n', '']] }, ['M204 Vztahy']],
      ['extra', { [`${T}/invoice.md`]: [['## Vztahy\n\n', '## Vztahy\n\n- **invoice** → **[product](./product.md)**: X\n']] }, ['M204 [product](./product.md)']],
      ['wrong path', { [`${T}/customer_vip.md`]: [['](./customer.md)', '](../customer.md)']] }, ['M204 Vztahy', 'M204 [customer](../customer.md)']],
    ],
    good: [
      ['links in free text', { [`${T}/invoice.md`]: [['přes `document_id`', 'přes `document_id`, viz [product](./product.md)\n\nViz [stock](./stock.md).']] }],
      ['one item for two edges', { [`${T}/invoice.md`]: [['- **invoice** → **[customer](./customer.md)**: přes `payer_id`\n', '']] }],
    ],
  },
  M205: {
    bad: [
      ['missing section', { [`${V}/invoice_summary_view.md`]: [['## Definice pohledu', '## Definice']] }, ['M205 invoice_summary_view']],
      ['missing sql', { [`${V}/invoice_summary_view.md`]: [['```sql', '```']] }, ['M205 Definice pohledu']],
    ],
    good: [['heading inside the code', { [`${V}/invoice_summary_view.md`]: [['SELECT', '## Sloupce\nSELECT']] }]],
  },
  M301: {
    bad: [
      ['no documentation', { [`${D}/Stock.md`]: null }, ['M301 ']],
      ['missing table', { [`${D}/Stock.d2`]: [['...@../tables/stock\n', '...@../tables/stock\n...@../tables/customer\n']] }, ['M301 Tabulky']],
      ['extra table', { [`${D}/Stock.d2`]: [['...@../tables/product\n', '']] }, ['M301 [product](../tables/product.md)']],
    ],
    good: [
      ['different order', { [`${D}/Stock.d2`]: [['...@../tables/product\n...@../tables/stock\n', '...@../tables/stock\n...@../tables/product\n']] }],
      ['links in descriptions', { [`${D}/Stock.md`]: [['Prodávané zboží', 'Viz [faktura](../tables/invoice.md)']] }],
    ],
  },
  M302: {
    bad: [
      ['table', { [README]: [['[product](./tables/product.md)', 'product']] }, ['M302 Tabulky']],
      ['view in the wrong list', { [README]: [['## Pohledy', '## Další']] }, ['M302 ShopDB/public']],
      ['diagram', { [README]: [['[Stock](./diagrams/Stock.md)', 'Stock']] }, ['M302 Diagramy']],
      ['no README', { 'ShopDB/documents/README.md': null }, ['M302 ', 'M302 ']],
    ],
    good: [['path without ./', { [README]: [['(./tables/product.md)', '(tables/product.md)']] }]],
  },
  M303: {
    bad: [
      ['not last', { [`${D}/Stock.d2`]: [['...@../tables/product\n', ''], ['common/placeholders', 'common/placeholders\n...@../tables/product']] }, ['M303 ../tables/product']],
      ['missing', { [`${D}/Stock.d2`]: [['...@../../../common/placeholders', '']] }, ['M303 ../tables/invoice_line']],
    ],
    good: [['comment behind', { [`${D}/Stock.d2`]: [['common/placeholders', 'common/placeholders\n# Konec']] }]],
  },
  M401: {
    bad: [
      ['schema', { 'ShopDB/public/json-schemes/customer.settings.schema.json': null }, ['M401 settings']],
      ['documentation', { 'ShopDB/public/json-schemes/customer.settings.schema.md': null }, ['M401 settings']],
      ['type json', { [`${T}/product.d2`]: [['weight: double precision', 'weight: json']], [`${T}/product.md`]: [['double precision', 'json']] }, ['M401 weight', 'M401 weight']],
    ],
    good: [['view', { [`${V}/invoice_summary_view.d2`]: [['numeric(12, 2)', 'jsonb']], [`${V}/invoice_summary_view.md`]: [['numeric(12, 2)', 'jsonb']] }]],
  },
  M402: {
    bad: [
      ['missing column', { [SEED]: [['"name": "enum_code"', '"name": "code"']] }, ['M402 "columns"', 'M402 code']],
      ['type', { [SEED]: [['varchar(100)', 'varchar(10)']] }, ['M402 name']],
      ['required', { [SEED]: [['"type": "varchar(100)",\n          "required": true', '"type": "varchar(100)"']] }, ['M402 name']],
      ['order', { [SEED]: [['"name": "id"', '"name": "x"'], ['"name": "name"', '"name": "id"'], ['"name": "x"', '"name": "name"'], ['"type": "integer"', '"type": "varchar(100)"'], ['"type": "varchar(100)",\n          "required": true\n', '"type": "integer",\n          "required": true\n']] }, ['M402 name']],
      ['invalid JSON', { [SEED]: '{' }, ['M402 ']],
      ['no table', { 'ShopDB/public/seeds/missing.json': '{}' }, ['M402 ']],
    ],
    good: [
      ['schema of seeds', { 'ShopDB/public/seeds/seed.schema.json': '{}' }],
      ['data are not checked', { [SEED]: [['"name": "Nový"', '"title": "Nový"']] }],
    ],
  },
  M403: {
    bad: [
      ['second seed', { 'ShopDB/public/seeds/customer_status_2.json': '{"table": {"name": "customer_status"}}' }, ['M403 customer_status']],
      ['no file named after the table', {
        [SEED]: null,
        'ShopDB/public/seeds/a.json': '{"table": {"name": "customer_status"}}',
        'ShopDB/public/seeds/b.json': '{"table": {"name": "customer_status"}}',
      }, ['M403 customer_status', 'M403 customer_status']],
    ],
    good: [['same table name in another schema', {
      'ShopDB/documents/seeds/document.json': '{"table": {"name": "customer_status", "schema": {"columns": ['
        + '{"name": "id", "type": "uuid", "required": true}, {"name": "file_name", "type": "varchar(255)", "required": true}]}}}',
    }]],
  },
  M501: {
    bad: [['column', { [`${T}/product.d2`]: [['weight: double precision {constraint: [null]}', 'weight: double precision']], [`${T}/product.md`]: [['| double precision | null |', '| double precision | |']] }, ['M501 weight']]],
    good: [['computed column', { [`${T}/product.d2`]: [['{constraint: [null]}', '{constraint: [computed: a, b]}']], [`${T}/product.md`]: [['| double precision | null |', '| double precision | computed |']] }]],
  },
  M502: {
    bad: [
      ['small letter', { [`${T}/product.d2`]: [['# Hmotnost', '# hmotnost']] }, ['M502 hmotnost v kg']],
      ['period', { [`${T}/product.d2`]: [['# Prodávané zboží', '# Prodávané zboží.']] }, ['M502 Prodávané zboží.']],
    ],
    good: [
      ['code first', { [`${T}/product.d2`]: [['# Hmotnost', '# `weight` = hmotnost']] }],
      ['accented letter', { [`${T}/product.d2`]: [['# Hmotnost', '# Číselná hmotnost']] }],
    ],
  },
};

describe.each(Object.entries(cases))('%s', (_code, { bad, good }) => {
  test.each(bad)('finding: %s', (_name, changes, expected) => {
    expect(found(changes).sort()).toEqual([...expected].sort());
  });
  test.each(good)('no finding: %s', (_name, changes) => {
    expect(check(changes)).toEqual([]);
  });
});

describe('settings', () => {
  const changes: Record<string, Change> = { [`${T}/product.d2`]: [['# Hmotnost', '# hmotnost']] };

  test('default severity', () => {
    expect(check(changes)[0]?.severity).toBe(CHECKS.M502);
  });
  test('changed severity', () => {
    expect(check(changes, { M502: 'error' })[0]?.severity).toBe('error');
  });
  test('disabled check', () => {
    expect(check(changes, { M502: 'off' })).toEqual([]);
  });
  test('unknown codes and values are ignored', () => {
    expect(parseCheckSettings({ M001: 'off', M002: 'fatal', M999: 'error', toString: 'off' })).toEqual({ M001: 'off' });
    expect(parseCheckSettings(undefined)).toEqual({});
  });
  test('package.json offers every check with its default severity', () => {
    const { properties } = packageJson.contributes.configuration.properties['d2PsqlModel.checks'];
    expect(Object.entries(properties).map(([code, { default: severity }]) => [code, severity])).toEqual(Object.entries(CHECKS));
  });
});
