import type { Row } from './d2';
import type { LineEdit } from './documentation';
import { isLogical, type Model, type Relation } from './model';

/** Foreign keys whose column is not a source of any physical edge, except the edge at the given line. */
export function foreignKeysWithoutEdge({ file, table }: Relation, exceptLine?: number): Row[] {
  const connected = new Set(file.edges
    .filter(edge => edge.startLine !== exceptLine && !isLogical(edge))
    .flatMap(edge => edge.columns.map(column => column.source.text)));
  return (table?.rows ?? []).filter(row => row.foreignKey?.target && !connected.has(row.name.text));
}

/** Block with the edge for a foreign key, behind the last edge of the file or behind the table. */
export function createEdge(model: Model, relation: Relation, row: Row): LineEdit | undefined {
  const target = row.foreignKey?.target;
  const { table, file } = relation;
  if (!table || !target) return undefined;
  const targets = model.resolve(target.table.text, relation);
  if (targets.length !== 1) return undefined;

  const parts = compositeKey(model, relation, row);
  const label = parts.length > 1 ? `(${parts.map(part => part.name.text).join(', ')})` : `${row.name.text} = ${target.column.text}`;
  const line = Math.max(table.endLine, ...file.edges.map(edge => edge.endLine)) + 1;
  return {
    start: line,
    end: line,
    lines: ['', `${table.name.text} <-> ${target.table.text}: ${label} {`, `  class: ${edgeClass(model, relation, parts, targets[0]!)}`, '}'],
  };
}

/** Foreign keys that together lead to the composite primary key of one table; their names must be the same there. */
function compositeKey(model: Model, relation: Relation, row: Row): Row[] {
  const name = row.foreignKey!.target!.table.text;
  const primaryKey = model.resolve(name, relation)[0]?.table?.rows.filter(item => item.primaryKey) ?? [];
  const candidates = foreignKeysWithoutEdge(relation).filter(({ name: own, foreignKey }) =>
    foreignKey!.target!.table.text === name && foreignKey!.target!.column.text === own.text);
  const parts = primaryKey.map(key => candidates.find(item => item.name.text === key.name.text));
  const isComplete = parts.length > 1 && parts.every(part => part !== undefined) && parts.includes(row);
  return isComplete ? parts : [row];
}

function edgeClass(model: Model, { table }: Relation, columns: Row[], target: Relation): string {
  // A table of lists is recognized by the edges that already lead to it.
  const classes = model.incoming(target).filter(({ edge }) => !isLogical(edge)).map(({ edge }) => edge.class?.text);
  if (classes.filter(name => name === 'link_to_list_item').length * 2 > classes.length) return 'link_to_list_item';
  const primaryKey = table!.rows.filter(row => row.primaryKey);
  const isWholeKey = primaryKey.length === columns.length && primaryKey.every(row => columns.includes(row));
  // At most one row may refer to the same target row.
  return isWholeKey || (columns.length === 1 && columns[0]!.unique) ? 'one_to_one_opt' : 'many_to_one';
}
