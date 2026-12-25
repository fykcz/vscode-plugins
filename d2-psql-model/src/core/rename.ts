import { validateName } from './creation';
import type { Span } from './d2';
import { findLinks, findSection, plainText } from './markdown';
import { importPath, resolvePath, type Model, type Relation, type Schema } from './model';
import { relatedFiles, type Location } from './navigation';

export interface TextChange extends Location {
  text: string;
  /** `model` changes belong to the renaming, the others only may refer to the table. */
  kind: 'model' | 'text' | 'code block';
}

export interface Renaming {
  /** Changes of texts, by paths before the files are renamed. They do not overlap. */
  changes: TextChange[];
  files: { from: string; to: string }[];
}

/** Texts of Markdown files by path relative to the model root, including those outside the index. */
export type Documents = ReadonlyMap<string, string>;

interface MdLine {
  text: string;
  number: number;
  isCode: boolean;
}

/** Returns a reason why the table cannot have the name. */
export function validateRename(model: Model, relation: Relation, name: string): string | undefined {
  if (name === relation.name) return undefined;
  const reason = validateName(model, relation, relation.kind, name);
  if (reason) return reason;
  const existing = renamedFiles(model, relation, name).find(({ to }) => model.has(to));
  if (existing) return `File ${existing.to} already exists`;
  return isAmbiguous(model, relation, name)
    ? `References would be ambiguous, "${name}" already exists in another schema` : undefined;
}

export function planRename(model: Model, relation: Relation, name: string, documents: Documents): Renaming {
  const files = renamedFiles(model, relation, name);
  const changes = [
    ...d2Changes(model, relation, name),
    ...[...documents].flatMap(([path, text]) => documentChanges(model, relation, name, files, path, text)),
    ...jsonChanges(model, relation, name, files),
  ];
  return { changes, files };
}

/** Places in inline code of the documentation that contain the name. */
export function codeMentions(name: string, documents: Documents): Location[] {
  return [...documents].flatMap(([path, text]) => markdownLines(text)
    .filter(line => !line.isCode)
    .flatMap(line => {
      const code = codeSpans(line);
      return occurrences(line, name).filter(span => code.some(item => overlaps(item, span))).map(span => ({ path, span }));
    }));
}

function renamedFiles(model: Model, relation: Relation, name: string): Renaming['files'] {
  const { documentation, seed, jsonSchemas } = relatedFiles(model, relation);
  return [relation.path, documentation, seed, ...jsonSchemas].filter(path => path !== undefined).map(from => {
    const nameStart = from.lastIndexOf('/') + 1;
    return { from, to: from.slice(0, nameStart) + name + from.slice(nameStart + relation.name.length) };
  });
}

/** Tables are found by the nearest name, so another table with the new name could take over some references. */
function isAmbiguous(model: Model, relation: Relation, name: string): boolean {
  const namesakes = model.relations.filter(item => item.name === name);
  if (namesakes.length === 0) return false;
  const distance = (a: Schema, b: Schema) => a.database !== b.database ? 2 : a.schema !== b.schema ? 1 : 0;
  return model.relations.some(source => {
    const names = [
      ...source.file.edges.map(edge => edge.target.text),
      ...(source.table?.rows ?? []).flatMap(row => row.foreignKey?.target?.table.text ?? []),
    ];
    const own = distance(source, relation);
    const nearest = Math.min(...namesakes.map(item => distance(source, item)));
    const refersToRelation = names.includes(relation.name) && model.resolve(relation.name, source).includes(relation);
    return (refersToRelation && nearest <= own) || (names.includes(name) && own <= nearest);
  });
}

function d2Changes(model: Model, relation: Relation, name: string): TextChange[] {
  const changes: TextChange[] = [];
  const replace = (path: string, span: Span, from = relation.name, to = name) => {
    const change = replaceLast(model.text(path)!, path, span, from, to);
    if (change) changes.push(change);
  };

  if (relation.table?.name.text === relation.name) replace(relation.path, relation.table.name.span);
  for (const row of relation.table?.rows ?? []) {
    if (row.kind === 'index') replace(relation.path, row.name.span, row.name.text, indexName(row.name.text, relation.name, name));
  }
  for (const { source } of relation.file.edges) {
    if (source.text === relation.name) replace(relation.path, source.span);
  }
  for (const source of model.relations) {
    for (const { edge, targets } of model.outgoing(source)) {
      if (targets.includes(relation)) replace(source.path, edge.target.span);
    }
    for (const { table } of (source.table?.rows ?? []).flatMap(row => row.foreignKey?.target ?? [])) {
      if (table.text === relation.name && model.resolve(table.text, source).includes(relation)) replace(source.path, table.span);
    }
  }
  for (const path of model.paths()) {
    for (const item of model.d2File(path.endsWith('.d2') ? path : '')?.imports ?? []) {
      if (importPath(path, item) === relation.path) replace(path, item.path.span);
    }
  }
  return changes;
}

function documentChanges(
  model: Model, relation: Relation, name: string, files: Renaming['files'], path: string, text: string,
): TextChange[] {
  const old = relation.name;
  const isOwn = path === relation.path.replace(/\.d2$/, '.md');
  const lines = markdownLines(text);
  const changes: TextChange[] = [];
  const add = (line: number, start: number, from: string, to: string, kind: TextChange['kind'] = 'model') =>
    changes.push({ path, span: { line, start, end: start + from.length }, text: to, kind });

  addTableCells(model, relation, name, path, isOwn, add);

  if (isOwn || files.some(file => file.from === path)) {
    const title = lines.find(line => !line.isCode && /^#\s/.test(line.text));
    const start = title && occurrences(title, old)[0]?.start;
    // Only a title that starts with the name is the name of the table, not a common word.
    if (start !== undefined && /^#\s+[`*]*$/.test(title!.text.slice(0, start))) add(title!.number, start, old, name);
  }

  for (const line of lines) {
    if (line.isCode) {
      for (const { start } of occurrences(line, old)) add(line.number, start, old, name, 'code block');
      continue;
    }
    /** Occurrences that are not a text: inline code and targets of links. */
    const skipped = codeSpans(line);

    const relationship = isOwn && /^\s*[-*]\s+\*\*([^*[\]]+)\*\*\s*→/.exec(line.text);
    if (relationship && relationship[1] === old) add(line.number, line.text.indexOf('**') + 2, old, name);

    for (const link of findLinks({ text: line.text, span: { line: line.number, start: 0, end: line.text.length } })) {
      const textStart = link.span.start + 1;
      const targetStart = line.text.indexOf(link.target, textStart + link.text.length + 2);
      skipped.push({ line: line.number, start: targetStart, end: link.span.end });
      const file = files.find(({ from }) => from === resolvePath(path, link.target));
      if (!file) continue;
      add(line.number, targetStart + link.target.lastIndexOf('/') + 1, old, name);
      // Other texts than the name of the table or its file are ordinary words.
      const label = /^([`*]*)([\p{L}\p{N}_]+)(?:\.[\p{L}\p{N}_.]+)?[`*]*$/u.exec(link.text);
      if (label?.[2] === old) add(line.number, textStart + label[1]!.length, old, name);
    }

    const changed = changes.filter(change => change.span.line === line.number).map(change => change.span);
    for (const span of occurrences(line, old)) {
      if (![...skipped, ...changed].some(item => overlaps(item, span))) add(line.number, span.start, old, name, 'text');
    }
  }
  return changes;
}

/** Foreign keys and own indexes in section "Sloupce". */
function addTableCells(
  model: Model, relation: Relation, name: string, path: string, isOwn: boolean,
  add: (line: number, start: number, from: string, to: string) => void,
): void {
  const source = path.endsWith('.md') ? model.relationAt(path.replace(/\.md$/, '.d2')) : undefined;
  const file = source && model.markdown(path);
  for (const { cells } of (file && findSection(file, 'Sloupce')?.tables[0]?.rows) ?? []) {
    const [nameCell, , constraints] = cells;
    const row = source!.table?.rows.find(item => item.name.text === plainText(nameCell?.text ?? ''));
    if (!row) continue;
    if (isOwn && row.kind === 'index') {
      const renamed = indexName(row.name.text, relation.name, name);
      if (renamed !== row.name.text) {
        add(nameCell!.span.line, nameCell!.span.start + nameCell!.text.indexOf(row.name.text), row.name.text, renamed);
      }
    }
    const target = row.foreignKey?.target?.table.text;
    if (constraints && target === relation.name && model.resolve(target, source!).includes(relation)) {
      const { line, start } = constraints.span;
      const mention = occurrences({ text: constraints.text, number: line, isCode: false }, target)
        .find(({ end }) => constraints.text[end] === '.');
      if (mention) add(line, start + mention.start, target, name);
    }
  }
}

/** Table name in the seed, titles of its JSON schemas and references between schemas. */
function jsonChanges(model: Model, relation: Relation, name: string, files: Renaming['files']): TextChange[] {
  const { seed } = relatedFiles(model, relation);
  const changes: TextChange[] = [];
  for (const path of model.paths().filter(item => item.endsWith('.json'))) {
    const text = model.text(path)!.replace(/^\uFEFF/, '');
    const add = (offset: number) => {
      const before = text.slice(0, offset).split(/\r\n|\r|\n/);
      const start = before.at(-1)!.length;
      const span = { line: before.length - 1, start, end: start + relation.name.length };
      changes.push({ path, span, text: name, kind: 'model' });
    };
    if (path === seed) {
      // The first name in the object "table" belongs to the table, the next ones to the schema and columns.
      const match = /"table"\s*:\s*\{\s*"name"\s*:\s*"([^"]*)"/.exec(text);
      if (match?.[1] === relation.name) add(match.index + match[0].length - 1 - relation.name.length);
    } else if (path.includes('/json-schemes/')) {
      const isOwn = files.some(({ from }) => from === path);
      for (const match of text.matchAll(/"(title|\$ref|\$id)"\s*:\s*"([^"#]*)/g)) {
        const [whole, key, value = ''] = match;
        const valueStart = match.index + whole.length - value.length;
        if (key === 'title') {
          if (isOwn && occurrences({ text: value, number: 0, isCode: false }, relation.name)[0]?.start === 0) add(valueStart);
          continue;
        }
        const nameStart = value.lastIndexOf('/') + 1;
        const refersToFile = key === '$id'
          ? isOwn && path.endsWith(`/${value.slice(nameStart)}`)
          : files.some(({ from }) => from === resolvePath(path, value));
        if (value !== '' && refersToFile) add(valueStart + nameStart);
      }
    }
  }
  return changes;
}

/** Name of an index `ux_` or `ix_` with the name of the table replaced. */
function indexName(index: string, from: string, to: string): string {
  return /^(?:ux|ix)_/.test(index) ? index.replace(new RegExp(`(?<=_)${from}(?=_|$)`), to) : index;
}

/** Quotes and the path in front of the name stay as they are. */
function replaceLast(text: string, path: string, span: Span, from: string, to: string): TextChange | undefined {
  const line = text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/)[span.line]!;
  const index = line.slice(span.start, span.end).lastIndexOf(from);
  if (index < 0 || from === to) return undefined;
  const start = span.start + index;
  return { path, span: { line: span.line, start, end: start + from.length }, text: to, kind: 'model' };
}

function markdownLines(text: string): MdLine[] {
  let fence: string | undefined;
  return text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/).map((line, number) => {
    const match = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
    const wasCode = fence !== undefined;
    if (fence === undefined) fence = match?.[1];
    else if (match?.[1]!.startsWith(fence) && match[2]!.trim() === '') fence = undefined;
    return { text: line, number, isCode: wasCode };
  });
}

function codeSpans({ text, number }: MdLine): Span[] {
  return [...text.matchAll(/(?<!`)(`+)(?!`)(.+?)(?<!`)\1(?!`)/g)]
    .map(match => ({ line: number, start: match.index, end: match.index + match[0].length }));
}

/** Occurrences of the whole name, not of a longer one that contains it. */
function occurrences({ text, number }: MdLine, name: string): Span[] {
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}_])${name.replace(/[^\p{L}\p{N}_]/gu, '\\$&')}(?![\\p{L}\\p{N}_])`, 'gu');
  return [...text.matchAll(pattern)].map(({ index }) => ({ line: number, start: index, end: index + name.length }));
}

function overlaps(a: Span, b: Span): boolean {
  return a.line === b.line && a.start < b.end && b.start < a.end;
}
