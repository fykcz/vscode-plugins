import { beforeEach, expect, test } from 'vitest';
import { loadModel } from '../src/core/loader';
import type { Model } from '../src/core/model';
import { buildTree, type TreeNode } from '../src/core/tree';
import { MODEL_ROOT } from './fixtures';

let model: Model;
beforeEach(async () => { model = await loadModel(MODEL_ROOT); });

const labels = (nodes: TreeNode[]) => nodes.map(node => node.label);

function find(nodes: TreeNode[], ...path: string[]): TreeNode {
  const [label, ...rest] = path;
  const node = nodes.find(n => n.label === label);
  if (!node) throw new Error(`${label} not found in ${labels(nodes).join()}`);
  return rest.length > 0 ? find(node.children, ...rest) : node;
}

test('databases, schemas, then diagrams before tables and views in alphabetical order', () => {
  const tree = buildTree(model);
  expect(labels(tree)).toEqual(['LogDB', 'ShopDB']);
  expect(labels(find(tree, 'ShopDB').children)).toEqual(['documents', 'public']);
  expect(labels(find(tree, 'ShopDB', 'documents').children)).toEqual(['document', 'document_content']);
  expect(labels(find(tree, 'ShopDB', 'public').children)).toEqual([
    'diagrams', 'catalog_item', 'customer', 'customer_status', 'customer_vip', 'invoice', 'invoice_line',
    'invoice_payment', 'invoice_summary_view', 'product', 'stock', 'stock_reservation',
  ]);
  expect(find(tree, 'ShopDB', 'public', 'invoice_summary_view').kind).toBe('view');
});

test('outgoing and incoming edges lead to the other table', () => {
  const edges = find(buildTree(model), 'ShopDB', 'public', 'invoice').children
    .map(({ kind, label, description, location }) => [kind, label, description, location?.path]);
  expect(edges).toEqual([
    ['outgoing', 'customer', 'customer_id', 'ShopDB/public/tables/customer.d2'],
    ['outgoing', 'customer', 'payer_id', 'ShopDB/public/tables/customer.d2'],
    ['outgoing', 'invoice', 'parent_id', 'ShopDB/public/tables/invoice.d2'],
    ['outgoing', 'documents/document', 'document_id', 'ShopDB/documents/tables/document.d2'],
    ['incoming', 'LogDB/public/event_log', 'invoice_id', 'LogDB/public/tables/event_log.d2'],
    ['incoming', 'invoice', 'parent_id', 'ShopDB/public/tables/invoice.d2'],
    ['incoming', 'invoice_line', 'invoice_id', 'ShopDB/public/tables/invoice_line.d2'],
    ['incoming', 'invoice_payment', 'invoice_id', 'ShopDB/public/tables/invoice_payment.d2'],
  ]);
});

test('edge to an unknown table leads to its line', () => {
  model.removeFile('ShopDB/documents/tables/document.d2');
  expect(find(buildTree(model), 'ShopDB', 'public', 'invoice', 'document'))
    .toMatchObject({ broken: true, location: { path: 'ShopDB/public/tables/invoice.d2', span: { line: 32 } } });
});

test('seed is listed below the edges', () => {
  const children = find(buildTree(model), 'ShopDB', 'public', 'customer_status').children;
  expect(children.map(node => node.kind)).toEqual(['incoming', 'seed']);
  expect(children[1]).toMatchObject({
    label: 'customer_status.json',
    location: { path: 'ShopDB/public/seeds/customer_status.json' },
  });
  model.removeFile('ShopDB/public/seeds/customer_status.json');
  expect(find(buildTree(model), 'ShopDB', 'public', 'customer_status').children).toHaveLength(1);
});

test('identifiers are unique', () => {
  const ids = (nodes: TreeNode[]): string[] => nodes.flatMap(node => [node.id, ...ids(node.children)]);
  const all = ids(buildTree(model));
  expect(new Set(all).size).toBe(all.length);
});

test('filter by name', () => {
  const tree = buildTree(model, ' Event');
  expect(labels(tree)).toEqual(['LogDB']);
  expect(labels(find(tree, 'LogDB', 'public').children)).toEqual(['diagrams', 'event_log']);
  expect(labels(find(buildTree(model, 'payment'), 'ShopDB', 'public').children)).toEqual(['invoice_payment']);
  expect(buildTree(model, 'nothing')).toEqual([]);
});
