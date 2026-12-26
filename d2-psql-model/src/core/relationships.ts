import { posix } from 'node:path';
import type { Edge, Row, Token } from './d2';
import type { LineEdit } from './documentation';
import { findLinks, findSection, parseMarkdown, type MdLink, type MdSection } from './markdown';
import { isLogical, resolvePath, type Model, type Relation } from './model';

export interface RelationshipHistory {
  /** Edges as they were when the documentation was last updated. */
  previous?: Edge[];
  /** Items removed from the documentation. An edge that returns gets its text back. */
  removed: RemovedItem[];
}

interface RemovedItem {
  /** Documentation of the target table. */
  target: string;
  lines: string[];
}

interface Item extends RemovedItem {
  start: number;
}

interface KnownEdge {
  edge: Edge;
  relation: Relation;
  target: string;
}

const LOGICAL_NOTE = ' (logická vazba, bez fyzického cizího klíče)';

/** Link to the target in "- **source** → **[target](./target.md)**: free text". */
export function relationshipLink(line: Token): MdLink | undefined {
  const match = /^[-*]\s+.*?→\s*/.exec(line.text);
  return match ? findLinks(line).find(link => link.span.start - line.span.start <= match[0].length + 2) : undefined;
}

/**
 * Brings section "Vztahy" in line with the edges. Existing items keep their text and order, except for those
 * in the generated form. Returns undefined when there is nothing to do or when it is not safe.
 */
export function updateRelationships(model: Model, relation: Relation, history?: RelationshipHistory): LineEdit | undefined {
  const path = documentationPath(relation.path);
  const text = model.text(path);
  if (text === undefined || !relation.table) return undefined;
  const edges: KnownEdge[] = [];
  for (const { edge, targets } of model.outgoing(relation)) {
    // Without a single known target there is nothing to link to. The edge may be just being written.
    if (targets.length !== 1 || edge.columns.length === 0) return undefined;
    edges.push({ edge, relation: targets[0]!, target: documentationPath(targets[0]!.path) });
  }

  const lines = text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/);
  const file = parseMarkdown(text);
  const section = findSection(file, 'Vztahy');
  const generate = (known: KnownEdge) => generateItem(relation, known);
  if (!section) {
    if (edges.length === 0) return undefined;
    const created = ['', '## Vztahy', '', ...edges.map(generate)];
    const lastText = lines.findLastIndex(line => line.trim() !== '');
    const end = file.sections.some(({ level }) => level === 2) ? lastText + 1 : lines.length;
    return { start: end, end, lines: created };
  }

  const items = readItems(section, path, lines);
  if (items.length === 0 && section.tables.length > 0) return convertTable(relation, section, path, edges);

  const assigned = assign(edges, items);
  const taken = new Set(assigned.values());
  const connected = new Set(edges.map(({ target }) => target));
  const current = new Set(edges.map(({ edge }) => sourceColumns(edge).join()));
  const cancelled = (history?.previous ?? []).filter(edge => !current.has(sourceColumns(edge).join()));

  // Texts written by the author may look the same, so it takes more than the form to write an item again.
  const previousLines = new Set((history?.previous ?? []).flatMap(edge => {
    const [target, ...others] = model.resolve(edge.target.text, relation);
    return target && others.length === 0 && edge.columns.length > 0
      ? [generateItem(relation, { edge, relation: target, target: documentationPath(target.path) })] : [];
  }));
  const isOutdated = (item: Item, { edge }: KnownEdge) =>
    isGenerated(item) && (!mentions(item, edge) || previousLines.has(item.lines[0]!));

  /** New content of the section by the line of the original one, an empty array deletes the line. */
  const changed = new Map<number, string[]>();
  for (const item of items) {
    if (taken.has(item)) continue;
    // A line that belongs to no single edge may be an explanation of its author.
    const isCancelled = !connected.has(item.target) || isGenerated(item) || cancelled.some(edge => mentions(item, edge));
    if (!isCancelled) continue;
    item.lines.forEach((_, i) => changed.set(item.start + i, []));
    history?.removed.push({ target: item.target, lines: item.lines });
  }

  const headingLine = section.heading.span.line;
  let previousLine = items.length > 0 ? items[0]!.start - 1 : headingLine;
  for (const known of edges) {
    const item = assigned.get(known);
    if (item) {
      if (isOutdated(item, known)) changed.set(item.start, [generate(known)]);
      previousLine = item.start + item.lines.length - 1;
      continue;
    }
    const removed = history?.removed.findLastIndex(old => old.target === known.target && mentions(old, known.edge)) ?? -1;
    const added = removed >= 0 ? history!.removed.splice(removed, 1)[0]!.lines : [generate(known)];
    const before = changed.get(previousLine) ?? [lines[previousLine]!];
    const isFirst = previousLine === headingLine && before.length === 1;
    changed.set(previousLine, [...before, ...(isFirst ? [''] : []), ...added]);
  }

  const next = file.sections[file.sections.indexOf(section) + 1]?.heading.span.line ?? lines.length;
  const original = lines.slice(headingLine, next);
  const updated = original.flatMap((line, i) => changed.get(headingLine + i) ?? [line]);
  if (edges.length === 0 && items.length > 0 && updated.slice(1).every(line => line.trim() === '')) {
    // The last item was removed, an empty section would remain. The blank line in front of it goes too.
    const start = lines[headingLine - 1]?.trim() === '' && headingLine > 1 ? headingLine - 1 : headingLine;
    return { start, end: headingLine + original.findLastIndex(line => line.trim() !== '') + 1, lines: [] };
  }
  return difference(original, updated, headingLine);
}

/** Item in the form `` `column` = `target column` ``. */
function generateItem(source: Relation, { edge, relation, target }: KnownEdge): string {
  const path = posix.relative(posix.dirname(source.path), target);
  const link = `[${relation.name}](${path.startsWith('.') ? path : `./${path}`})`;
  const place = relation.database !== source.database ? ` (databáze \`${relation.database}\`, schéma \`${relation.schema}\`)`
    : relation.schema !== source.schema ? ` (schéma \`${relation.schema}\`)` : '';
  // The same token on both sides means a composite key.
  const isComposite = edge.columns.length > 1 || edge.columns[0]!.source === edge.columns[0]!.target;
  const columns = isComposite ? `(${sourceColumns(edge).map(name => `\`${name}\``).join(', ')})`
    : edge.columns.map(pair => `\`${pair.source.text}\` = \`${pair.target.text}\``).join('');
  return `- **${source.name}** → **${link}**${place}: ${columns}`
    + (edge.note ? ` (\`${edge.note}\`)` : '') + (isLogical(edge) ? LOGICAL_NOTE : '');
}

/** Tells whether the item has no other text than columns and notes. */
function isGenerated({ lines }: RemovedItem): boolean {
  const columns = String.raw`(?:\`[^\`]+\` = \`[^\`]+\`|\(\`[^\`]+\`(?:, \`[^\`]+\`)*\))`;
  const place = String.raw`(?: \((?:databáze \`[^\`]+\`, )?schéma \`[^\`]+\`\))?`;
  const logical = LOGICAL_NOTE.replace(/[()]/g, '\\$&');
  const pattern = new RegExp(String.raw`^- \*\*[^*]+\*\* → \*\*\[[^\]]+\]\([^)]+\)\*\*${place}: ${columns}(?: \(\`[^\`]+\`\))?(?:${logical})?$`);
  return lines.length === 1 && pattern.test(lines[0]!);
}

function readItems(section: MdSection, path: string, lines: string[]): Item[] {
  return section.text.flatMap(line => {
    const link = relationshipLink(line);
    if (!link) return [];
    const start = line.span.line;
    let end = start + 1;
    // Indented lines continue the item.
    while (/^\s+\S/.test(lines[end] ?? '')) end++;
    return [{ target: resolvePath(path, link.target), start, lines: lines.slice(start, end) }];
  });
}

/** Finds the item of each edge: by the target and columns, and the remaining ones by the target when their number fits. */
function assign<T extends { target: string; lines: string[] }>(edges: KnownEdge[], items: T[]): Map<KnownEdge, T> {
  const result = new Map<KnownEdge, T>();
  const free = new Set(items);
  const take = (known: KnownEdge, item: T | undefined) => {
    if (item && free.delete(item)) result.set(known, item);
  };
  for (const known of edges) take(known, [...free].find(item => item.target === known.target && mentions(item, known.edge)));
  for (const target of new Set(edges.map(known => known.target))) {
    const remainingEdges = edges.filter(known => known.target === target && !result.has(known));
    const remainingItems = [...free].filter(item => item.target === target);
    if (remainingEdges.length === remainingItems.length) remainingEdges.forEach((known, i) => take(known, remainingItems[i]));
  }
  return result;
}

/** Turns a table of relationships into a list. Texts of its own are appended to the items. */
function convertTable(relation: Relation, section: MdSection, path: string, edges: KnownEdge[]): LineEdit | undefined {
  if (section.tables.length !== 1 || edges.length === 0) return undefined;
  const [table] = section.tables;
  const rows = table!.rows.map(({ cells, span }) => {
    const links = cells.flatMap(findLinks);
    return {
      cells, span, lines: cells.map(cell => cell.text),
      target: links.length === 1 ? resolvePath(path, links[0]!.target) : '',
    };
  });
  const assigned = assign(edges, rows);
  if (assigned.size !== rows.length) return undefined;

  const names = (item: Relation) => [item.name, ...(item.table?.rows ?? []).map((row: Row) => row.name.text)];
  const lines = edges.map(known => {
    const ownNames = new Set([...names(relation), ...names(known.relation)]);
    const texts = (assigned.get(known)?.cells ?? []).filter(cell => findLinks(cell).length === 0
      && (cell.text.match(/[\p{L}\p{N}_]+/gu) ?? []).some(word => !ownNames.has(word)));
    return [generateItem(relation, known), ...texts.map(cell => cell.text)].join('; ');
  });
  const start = table!.header.span.line;
  return { start, end: (table!.rows.at(-1)?.span.line ?? start + 1) + 1, lines };
}

function mentions({ lines }: { lines: string[] }, edge: Edge): boolean {
  const words = new Set(lines.join(' ').replace(/\]\([^)]*\)/g, ']').match(/[\p{L}\p{N}_]+/gu));
  return sourceColumns(edge).every(name => words.has(name));
}

function sourceColumns(edge: Edge): string[] {
  return edge.columns.map(pair => pair.source.text);
}

/** The smallest edit between two versions of the lines. */
function difference(original: string[], updated: string[], offset: number): LineEdit | undefined {
  let start = 0;
  while (start < original.length && start < updated.length && original[start] === updated[start]) start++;
  if (start === original.length && start === updated.length) return undefined;
  let same = 0;
  while (same < original.length - start && same < updated.length - start && original.at(-1 - same) === updated.at(-1 - same)) same++;
  return { start: offset + start, end: offset + original.length - same, lines: updated.slice(start, updated.length - same) };
}

function documentationPath(path: string): string {
  return path.replace(/\.d2$/, '.md');
}
