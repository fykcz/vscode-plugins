import type { Row, Table } from './d2';
import { isLogical, type Model, type Relation } from './model';
import type { Position } from './navigation';

export type CompletionKind = 'table' | 'column' | 'edge' | 'class' | 'type' | 'keyword';

export interface Completion {
  label: string;
  kind: CompletionKind;
  detail?: string;
  description?: string;
}

export interface Completions {
  /** Part of the line that the chosen item replaces. */
  start: number;
  end: number;
  /** The most likely items come first. */
  items: Completion[];
}

const NAME = String.raw`(?:"[^"]+"|[\p{L}\p{N}_]+)`;
const EDGE_TARGET = new RegExp(String.raw`^\s*${NAME}\s*<->\s*([\p{L}\p{N}_]*)$`, 'u');
const EDGE_LABEL = new RegExp(String.raw`^\s*${NAME}\s*<->\s*(${NAME})\s*:\s*"?([^"{]*)$`, 'u');
const PROPERTY_VALUE = new RegExp(String.raw`^\s+(${NAME})\s*:\s*([^{]*)$`, 'u');
const CONSTRAINT_LIST = /\{\s*constraint\s*:\s*\[(.*)$/;
const INDEX_NAME = /^(?:ux|ix|idx)_/;

const EDGE_CLASSES = [
  'many_to_one', 'one_to_one', 'one_to_one_opt', 'one_to_many',
  'link_to_list_item', 'inherits', 'logical_fk', 'logical_fk_one',
];
const COMMON_TYPES = [
  'uuid', 'integer', 'smallint', 'bigint', 'boolean', 'text', 'varchar(255)', 'numeric(10, 2)', 'date',
  'timestamp with time zone', 'timestamp without time zone', 'time', 'jsonb', 'double precision', 'bytea',
];
const CONSTRAINTS = ['not null', 'null', 'default:', 'primary_key', 'foreign_key', 'unique', 'check:', 'index'];

/** Suggestions for the place in a table or view file. */
export function completionsAt(model: Model, path: string, { line, character }: Position): Completions | undefined {
  const relation = model.relationAt(path);
  const text = model.text(path)?.split(/\r\n|\r|\n/)[line];
  if (!relation || text === undefined) return undefined;
  const before = text.slice(0, character);
  if (/(?:^|\s)#/.test(before)) return undefined;

  /** The replaced part consists of the last `length` characters and the rest of the word behind the cursor. */
  const suggest = (length: number, items: Completion[]): Completions => ({
    start: character - length,
    end: character + /^[\p{L}\p{N}_]*/u.exec(text.slice(character))![0].length,
    items: uniqueByLabel(items),
  });

  const edgeTarget = EDGE_TARGET.exec(before);
  if (edgeTarget) return suggest(edgeTarget[1]!.length, edgeTargets(model, relation, line));

  const edgeLabel = EDGE_LABEL.exec(before);
  if (edgeLabel) {
    const typed = edgeLabel[2]!;
    return suggest(...labelItems(model, relation, unquote(edgeLabel[1]!), typed, line));
  }

  const constraints = CONSTRAINT_LIST.exec(before);
  if (constraints) {
    const result = constraintItems(model, relation, constraints[1]!);
    return result && suggest(...result);
  }

  const property = PROPERTY_VALUE.exec(before);
  if (!property) return undefined;
  const name = unquote(property[1]!);
  const typed = property[2]!;
  const inside = ({ startLine, endLine }: { startLine: number; endLine: number }) => startLine < line && line <= endLine;
  if (relation.file.edges.some(inside)) {
    return name === 'class' ? suggest(typed.length, EDGE_CLASSES.map(label => ({ label, kind: 'class' }))) : undefined;
  }
  if (!relation.file.tables.some(inside)) return undefined;
  if (name === 'class') return suggest(typed.length, tableClasses(model));
  if (name === 'shape') return suggest(typed.length, [{ label: 'sql_table', kind: 'keyword' }]);
  if (INDEX_NAME.test(name)) return suggest(lastWord(typed).length, columnItems(relation.table));
  return suggest(typed.length, typeItems(model));
}

/** Tables from foreign keys that have no edge yet, then all others from the nearest ones. */
function edgeTargets(model: Model, relation: Relation, line: number): Completion[] {
  const missing = foreignKeysWithoutEdge(relation, line).map(row => row.foreignKey!.target!.table.text);
  const tables = tableNames(model, relation).map(target => tableItem(target));
  return [...tables.filter(item => missing.includes(item.label)), ...tables];
}

function labelItems(
  model: Model, relation: Relation, target: string, typed: string, line: number,
): [length: number, items: Completion[]] {
  // The second line of the label is a free note.
  if (typed.includes('\\n')) return [0, []];
  const own = columnItems(relation.table);
  if (typed.startsWith('(')) return [lastWord(typed).length, typed.includes(')') ? [] : own];

  const targetTables = model.resolve(target, relation).flatMap(item => item.table ?? []);
  if (typed.includes('=')) return [lastWord(typed).length, targetTables.flatMap(primaryKeyFirst)];

  const keys = foreignKeysWithoutEdge(relation, line).filter(row => row.foreignKey!.target!.table.text === target);
  const isComposite = targetTables.some(table => table.rows.filter(row => row.primaryKey).length > 1);
  const labels = isComposite && keys.length > 1
    ? [`(${keys.map(row => row.name.text).join(', ')})`]
    : keys.map(row => `${row.name.text} = ${row.foreignKey!.target!.column.text}`);
  return [typed.length, [...labels.map((label): Completion => ({ label, kind: 'edge', detail: 'foreign key' })), ...own]];
}

function constraintItems(
  model: Model, relation: Relation, typed: string,
): [length: number, items: Completion[]] | undefined {
  if (/\]\s*\}/.test(typed)) return undefined;
  const items = typed.split(';').map(item => item.trim());
  const current = /[^;]*$/.exec(typed)![0].trimStart();
  const previous = items.slice(0, -1);

  if (previous.at(-1) === 'foreign_key') {
    const dot = current.lastIndexOf('.');
    // Physical foreign keys cannot lead to another database.
    const tables = tableNames(model, relation).filter(target => target.database === relation.database);
    if (dot < 0) {
      return [current.length, tables.flatMap(target => primaryKey(target.table).map((row): Completion => ({
        ...tableItem(target),
        label: `${target.name}.${row.name.text}`,
      })))];
    }
    const targets = model.resolve(unquote(current.slice(0, dot)), relation);
    return [current.length - dot - 1, targets.flatMap(target => target.table ? primaryKeyFirst(target.table) : [])];
  }

  // Values of "default:" and "check:" are free expressions.
  if (current.includes(':')) return undefined;
  const used = new Set(previous.map(item => item.includes(':') ? `${item.slice(0, item.indexOf(':'))}:` : item));
  const isNullabilityUsed = used.has('null') || used.has('not null');
  const available = CONSTRAINTS.filter(item => !used.has(item) && !(isNullabilityUsed && /^(?:not )?null$/.test(item)));
  return [current.length, available.map(label => ({ label, kind: 'keyword' }))];
}

/** Foreign keys whose column is not a source of any physical edge, except the one being written. */
function foreignKeysWithoutEdge({ file, table }: Relation, line: number): Row[] {
  const connected = new Set(file.edges
    .filter(edge => edge.startLine !== line && !isLogical(edge))
    .flatMap(edge => edge.columns.map(column => column.source.text)));
  return (table?.rows ?? []).filter(row => row.foreignKey?.target && !connected.has(row.name.text));
}

/** Tables from the same schema first, then from the same database, then the others. */
function tableNames(model: Model, from: Relation): Relation[] {
  const distance = (item: Relation) =>
    item.database !== from.database ? 2 : item.schema !== from.schema ? 1 : 0;
  return [...model.relations]
    .filter(item => item.kind === 'table')
    .sort((a, b) => distance(a) - distance(b) || a.name.localeCompare(b.name));
}

function tableItem({ database, schema, name, table }: Relation): Completion {
  return { label: name, kind: 'table', detail: `${database}/${schema}`, description: table?.description?.text };
}

function columnItems(table: Table | undefined): Completion[] {
  return (table?.rows ?? []).filter(row => row.kind === 'column').map(columnItem);
}

function primaryKeyFirst(table: Table): Completion[] {
  return [...primaryKey(table).map(columnItem), ...columnItems(table)];
}

function primaryKey(table: Table | undefined): Row[] {
  return (table?.rows ?? []).filter(row => row.kind === 'column' && row.primaryKey);
}

function columnItem({ name, type, description }: Row): Completion {
  return { label: name.text, kind: 'column', detail: type.text, description: description?.text };
}

/** Classes from the shared styles, without those meant for edges. */
function tableClasses(model: Model): Completion[] {
  const classes: string[] = [];
  let depth = 0;
  for (const line of model.text('common/styles.d2')?.split(/\r\n|\r|\n/) ?? []) {
    const code = line.replace(/(^|\s)#.*$/, '');
    const name = depth === 1 && /^\s*([\p{L}\p{N}_-]+)\s*:\s*\{/u.exec(code)?.[1];
    if (name && !EDGE_CLASSES.includes(name)) classes.push(name);
    depth += (code.match(/\{/g)?.length ?? 0) - (code.match(/\}/g)?.length ?? 0);
  }
  return classes.sort().map(label => ({ label, kind: 'class' }));
}

/** Types used in the model from the most frequent one, then other common types. */
function typeItems(model: Model): Completion[] {
  const counts = new Map<string, number>();
  for (const row of model.relations.flatMap(relation => relation.table?.rows ?? [])) {
    if (row.kind === 'column') counts.set(row.type.text, (counts.get(row.type.text) ?? 0) + 1);
  }
  const used = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([type]) => type);
  return [...used, ...COMMON_TYPES].map(label => ({ label, kind: 'type' }));
}

function lastWord(text: string): string {
  return /[\p{L}\p{N}_]*$/u.exec(text)![0];
}

function unquote(name: string): string {
  return name.replace(/^"(.*)"$/, '$1');
}

function uniqueByLabel(items: Completion[]): Completion[] {
  const seen = new Set<string>();
  return items.filter(({ label }) => !seen.has(label) && seen.add(label));
}
