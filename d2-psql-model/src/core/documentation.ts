import type { Row, Table, Token } from './d2';
import { findSection, parseMarkdown, plainText, type MdRow } from './markdown';
import type { Model, Relation } from './model';

/** Replaces lines from `start` (inclusive) to `end` (exclusive); equal numbers mean an insertion before `start`. */
export interface LineEdit {
  start: number;
  end: number;
  lines: string[];
}

/** What is known about the table before the change. It allows to tell own texts of the documentation from copied ones. */
export interface History {
  /** The table as it was when the documentation was last updated. */
  previous?: Table;
  /** Rows removed from the documentation, by name. A column that returns gets its documentation back. */
  removed: Map<string, RemovedRow>;
}

interface RemovedRow {
  line: string;
  previous?: Row;
}

const HEADER = ['| Sloupec | Typ | Omezení | Popis |', '|---------|-----|---------|-------|'];

/** Descriptions of columns that usually have no comment in D2. */
const USUAL_DESCRIPTIONS: Record<string, string> = {
  id: 'Unikátní identifikátor záznamu',
  created_at: 'Datum a čas vytvoření záznamu',
  created_by: 'Identifikátor uživatele, který záznam vytvořil',
  updated_at: 'Datum a čas poslední změny záznamu',
  updated_by: 'Identifikátor uživatele, který záznam naposledy upravil',
};

/**
 * Brings the table in section "Sloupce" in line with the D2 file. Rows that already match stay untouched,
 * in the others only the wrong part changes. Returns undefined when there is nothing to do.
 */
export function updateColumns(model: Model, relation: Relation, history?: History): LineEdit | undefined {
  const text = model.text(relation.path.replace(/\.d2$/, '.md'));
  if (text === undefined || !relation.table) return undefined;
  const lines = text.split(/\r\n|\r|\n/);
  const file = parseMarkdown(text);
  const rows = relation.table.rows;
  const jsonSchemaLink = (row: Row) => {
    const name = `${relation.name}.${row.name.text}.schema.md`;
    return model.has(`${relation.database}/${relation.schema}/json-schemes/${name}`)
      ? `viz [JSON schéma](../json-schemes/${name})` : undefined;
  };

  const section = findSection(file, 'Sloupce');
  const table = section?.tables[0];
  if (!table) {
    const created = [...HEADER, ...rows.map(row => newRow(row, 4, jsonSchemaLink(row)))];
    if (section) {
      const line = section.heading.span.line + 1;
      return { start: line, end: line, lines: ['', ...created] };
    }
    const next = file.sections.find(item => item.level === 2)?.heading.span.line;
    return next === undefined
      ? { start: lines.length, end: lines.length, lines: ['', '## Sloupce', '', ...created] }
      : { start: next, end: next, lines: ['## Sloupce', '', ...created, ''] };
  }

  const documented = new Map<string, MdRow>();
  for (const row of table.rows) {
    const name = documentedName(row);
    if (!documented.has(name)) documented.set(name, row);
  }
  const renamed = findRenamed(relation.table, table.rows, documented);
  const previous = new Map(history?.previous?.rows.map(row => [row.name.text, row]));
  const used = new Set<MdRow>();
  const updated = rows.map(row => {
    const existing = documented.get(row.name.text) ?? renamed.get(row);
    if (existing) {
      used.add(existing);
      return updateRow(lines[existing.span.line]!, existing, row, previous.get(documentedName(existing)));
    }
    const removed = history?.removed.get(row.name.text);
    const restored = removed && parseMarkdown(`# \n${HEADER.join('\n')}\n${removed.line}`).sections[0]?.tables[0]?.rows[0];
    return restored
      ? updateRow(removed.line, restored, row, removed.previous)
      : newRow(row, table.header.cells.length, jsonSchemaLink(row));
  });

  for (const [name, row] of documented) {
    if (!used.has(row)) history?.removed.set(name, { line: lines[row.span.line]!, previous: previous.get(name) });
  }

  const headerLine = table.header.span.line;
  const start = headerLine + (/^[\s|:-]+$/.test(lines[headerLine + 1] ?? '') ? 2 : 1);
  const end = Math.max(start, (table.rows.at(-1)?.span.line ?? 0) + 1);
  const isSame = updated.length === end - start && updated.every((line, i) => line === lines[start + i]);
  return isSame ? undefined : { start, end, lines: updated };
}

/** The whole table for section "Sloupce" of a new document. */
export function documentationRows(table: Table): string[] {
  return [...HEADER, ...table.rows.map(row => newRow(row, 4))];
}

/** Constraints in the form used in the documentation, e.g. ``not null, foreign_key (`customer.id`)``. */
export function formatConstraints({ kind, constraints }: Row): string {
  const items: string[] = [];
  constraints.forEach(({ text, key, value }, i) => {
    const isTarget = constraints[i - 1]?.text === 'foreign_key' && /^[^\s.]+\.[^\s.]+$/.test(text);
    if (isTarget) items.push(`${items.pop()} (\`${text}\`)`);
    else if ((key === 'default' || key === 'check') && value) items.push(`${key}: \`${value}\``);
    else if (kind === 'column' && value === undefined && text.includes('=')) items.push(`\`${text}\``);
    else items.push(text);
  });
  return items.join(', ');
}

/**
 * A column renamed in D2 keeps its documentation. It is recognized by its place: between the same neighbors
 * there is the same number of unknown rows on both sides, and the type is the same.
 */
function findRenamed(table: Table, rows: MdRow[], documented: Map<string, MdRow>): Map<Row, MdRow> {
  const defined = new Set(table.rows.map(row => row.name.text));
  const newGaps = gaps(table.rows, row => documented.has(row.name.text) ? row.name.text : undefined);
  const oldGaps = gaps(rows, row => defined.has(documentedName(row)) ? documentedName(row) : undefined);
  const renamed = new Map<Row, MdRow>();
  for (const [place, added] of newGaps) {
    const removed = oldGaps.get(place);
    if (removed?.length !== added.length) continue;
    added.forEach((row, i) => {
      const type = plainText(removed[i]!.cells[1]?.text ?? '');
      if (normalizeType(type) === normalizeType(row.type.text)) renamed.set(row, removed[i]!);
    });
  }
  return renamed;
}

/** Groups items without a known name by their nearest known neighbors. */
function gaps<T>(items: T[], knownName: (item: T) => string | undefined): Map<string, T[]> {
  const result = new Map<string, T[]>();
  let previous = '';
  let gap: T[] = [];
  const close = (next: string) => {
    if (gap.length > 0) result.set(`${previous}|${next}`, gap);
    gap = [];
    previous = next;
  };
  for (const item of items) {
    const name = knownName(item);
    if (name === undefined) gap.push(item);
    else close(name);
  }
  close('');
  return result;
}

function updateRow(line: string, { cells }: MdRow, row: Row, previous?: Row): string {
  const [name, type, constraints, description] = cells;
  const changes: [cell: Token | undefined, text: string][] = [];
  const newDescription = updateDescription(description?.text ?? '', row, previous);
  if (newDescription !== undefined) changes.push([description, newDescription]);
  if (previous && formatConstraints(previous) !== formatConstraints(row)) {
    if (withoutBackticks(constraints?.text ?? '') !== withoutBackticks(formatConstraints(row))) {
      changes.push([constraints, escapeCell(formatConstraints(row))]);
    }
  } else if (plainText(constraints?.text ?? '') !== '' || row.nullability) {
    if (documentedNullability(constraints?.text ?? '') !== row.nullability) {
      changes.push([constraints, withNullability(constraints?.text ?? '', row.nullability)]);
    }
  }
  if (normalizeType(plainText(type?.text ?? '')) !== normalizeType(row.type.text)) {
    changes.push([type, sameStyle(type?.text ?? '', escapeCell(row.type.text))]);
  }
  if (plainText(name?.text ?? '') !== row.name.text) changes.push([name, sameStyle(name?.text ?? '', row.name.text)]);

  // From the last cell, so that positions of the others stay valid.
  for (const [cell, text] of changes) {
    if (!cell) continue;
    const { start, end } = cell.span;
    // An empty cell has no spaces of its own around the text.
    const isEmpty = start === end;
    line = isEmpty
      ? `${line.slice(0, start).trimEnd()} ${text} ${line.slice(end).trimStart()}`
      : line.slice(0, start) + text + line.slice(end);
  }
  return line;
}

/** Replaces the description only when it is missing or was copied from D2; a text of its own stays. */
function updateDescription(text: string, row: Row, previous?: Row): string | undefined {
  const wanted = escapeCell(row.description?.text ?? '');
  if (text === '') return wanted || undefined;
  if (!previous) return undefined;
  const copied = escapeCell(previous.description?.text ?? usualDescription(previous));
  // A note, such as a link to the JSON schema, may follow.
  if (copied === '' || (text !== copied && !text.startsWith(`${copied}; `))) return undefined;
  const updated = (wanted || escapeCell(usualDescription(row))) + text.slice(copied.length);
  return updated === text ? undefined : updated.replace(/^; /, '');
}

function withoutBackticks(text: string): string {
  return text.replaceAll('`', '');
}

function newRow(row: Row, cellCount: number, note?: string): string {
  const description = [row.description?.text ?? usualDescription(row), note].filter(Boolean).join('; ');
  const cells = [row.name.text, row.type.text, formatConstraints(row), description].slice(0, cellCount);
  return `|${cells.map(cell => cell === '' ? '  |' : ` ${escapeCell(cell)} |`).join('')}`;
}

function usualDescription({ kind, name, unique }: Row): string {
  if (kind === 'index') return unique ? 'Unikátní index' : 'Neunikátní index';
  if (kind === 'hypertable') return 'Rozdělení tabulky na části podle času (TimescaleDB)';
  return Object.hasOwn(USUAL_DESCRIPTIONS, name.text) ? USUAL_DESCRIPTIONS[name.text]! : '';
}

/** Changes only `null` / `not null` and keeps the other constraints as they are written. */
function withNullability(constraints: string, nullability: Row['nullability']): string {
  const parts = constraints.split(/([,;]\s*)/);
  const index = parts.findIndex((part, i) => i % 2 === 0 && /^(?:not )?null$/i.test(plainText(part)));
  if (index < 0) return [nullability, constraints].filter(Boolean).join(', ');
  if (nullability) parts[index] = sameStyle(parts[index]!, nullability);
  else parts.splice(index, 2);
  return parts.join('').replace(/[,;]\s*$/, '');
}

/** Keeps backticks or bold around the replaced text. */
function sameStyle(original: string, text: string): string {
  const style = /^(`+|\*\*).*\1$/.exec(original.trim())?.[1] ?? '';
  return style + text + style;
}

function documentedName(row: MdRow): string {
  return plainText(row.cells[0]?.text ?? '');
}

function escapeCell(text: string): string {
  return text.replace(/\|/g, '\\|');
}

/** Whitespace around punctuation has no meaning: `numeric(10,2)` equals `numeric(10, 2)`. */
export function normalizeType(type: string): string {
  return type.replace(/\s+/g, ' ').replace(/ ?([(),]) ?/g, '$1').trim();
}

/** Nullability written in the column "Omezení", in any order with other constraints. */
export function documentedNullability(constraints: string): 'null' | 'not null' | undefined {
  const items = constraints.split(/[,;]/).map(item => plainText(item.trim()).toLowerCase());
  return items.includes('not null') ? 'not null' : items.includes('null') ? 'null' : undefined;
}
