import { beforeEach, describe, expect, test } from 'vitest';
import { loadModel } from '../src/core/loader';
import type { Model } from '../src/core/model';
import { diagramSource, markTables, neighborhoodSource } from '../src/core/preview';
import { MODEL_ROOT } from './fixtures';

const T = 'ShopDB/public/tables';
let model: Model;
beforeEach(async () => { model = await loadModel(MODEL_ROOT); });

describe('diagram', () => {
  const source = () => diagramSource(model, model.diagrams.find(diagram => diagram.name === 'Stock')!);

  test('contains exactly the imported files', () => {
    expect(source().entry).toBe('ShopDB/public/diagrams/Stock.d2');
    expect([...source().files.keys()].sort()).toEqual([
      'ShopDB/public/diagrams/Stock.d2',
      `${T}/invoice_line.d2`, `${T}/product.d2`, `${T}/stock.d2`, `${T}/stock_reservation.d2`,
      'common/header.d2', 'common/placeholders.d2', 'common/styles.d2',
    ]);
  });

  test('knows also the tables drawn as placeholders', () => {
    expect([...source().relations.keys()].sort())
      .toEqual(['catalog_item', 'invoice', 'invoice_line', 'product', 'stock', 'stock_reservation']);
  });
});

describe('neighborhood', () => {
  const source = (path: string) => neighborhoodSource(model, model.relationAt(path)!);

  test('contains tables in both directions', () => {
    expect([...source(`${T}/stock.d2`).relations.keys()].sort()).toEqual(['invoice_line', 'product', 'stock', 'stock_reservation']);
    expect(source(`${T}/stock.d2`).files.get('neighborhood.d2')).toMatch(/^\.\.\.@common\/header\n\.\.\.@ShopDB\/public\/tables\/stock\n/);
  });

  test('crosses schemas and databases', () => {
    expect([...source(`${T}/invoice.d2`).relations.keys()].sort())
      .toEqual(['customer', 'document', 'event_log', 'invoice', 'invoice_line', 'invoice_payment']);
  });

  test('leaves out edges to other tables, but not those between neighbors', () => {
    const text = source(`${T}/stock.d2`).files.get(`${T}/invoice_line.d2`)!;
    expect(text).toContain('invoice_line <-> stock:');
    expect(text).not.toContain('<-> invoice:');
    expect(text).not.toContain('<-> catalog_item:');
    expect(source(`${T}/invoice.d2`).files.get('LogDB/public/tables/event_log.d2')).toContain('event_log <-> customer:');
    expect(model.text(`${T}/invoice_line.d2`)).toContain('<-> catalog_item:');
  });

  test('of a table without edges', () => {
    expect([...source('ShopDB/public/views/invoice_summary_view.d2').relations.keys()]).toEqual(['invoice_summary_view']);
  });
});

test('marks known tables in the picture', () => {
  const name = (text: string) => Buffer.from(text).toString('base64');
  const svg = `<g class="${name('stock')}"><g class="shape"></g></g><g class="${name('product')} list"></g><g class="${name('other')}"></g>`;
  expect(markTables(svg, new Set(['stock', 'product']))).toBe(
    `<g data-table="stock" class="${name('stock')}"><g class="shape"></g></g>`
    + `<g data-table="product" class="${name('product')} list"></g><g class="${name('other')}"></g>`);
});
