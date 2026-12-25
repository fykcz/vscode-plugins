import { posix } from 'node:path';
import type { Row, Span, Table } from './d2';
import { findLinks, findSection, plainText, type MdFile, type MdLink, type MdSection } from './markdown';
import { importPath, isLogical, resolvePath, type Diagram, type Model, type Relation } from './model';

export type Severity = 'error' | 'warning' | 'information';

/** Default severity of every check, see SPEC.md, chapter 5.3. */
export const CHECKS = {
  M001: 'error',
  M002: 'error',
  M003: 'warning',
  M004: 'error',
  M101: 'error',
  M102: 'error',
  M103: 'error',
  M104: 'error',
  M105: 'error',
  M106: 'error',
  M201: 'error',
  M202: 'warning',
  M203: 'warning',
  M204: 'warning',
  M205: 'warning',
  M301: 'warning',
  M302: 'warning',
  M303: 'warning',
  M401: 'warning',
  M402: 'warning',
  M403: 'error',
  M501: 'warning',
  M502: 'information',
} as const satisfies Record<string, Severity>;

export type CheckCode = keyof typeof CHECKS;

/** Overrides of the default severity; `off` disables the check. */
export type CheckSettings = Partial<Record<CheckCode, Severity | 'off'>>;

const SETTING_VALUES: readonly unknown[] = ['error', 'warning', 'information', 'off'];

/** Keeps only known codes with valid values, so that a typo in the settings does not disable anything. */
export function parseCheckSettings(value: unknown): CheckSettings {
  if (typeof value !== 'object' || value === null) return {};
  return Object.fromEntries(
    Object.entries(value).filter(([code, setting]) => Object.hasOwn(CHECKS, code) && SETTING_VALUES.includes(setting)));
}

export interface Finding {
  code: CheckCode;
  severity: Severity;
  message: string;
  /** Path relative to the model root. */
  path: string;
  span: Span;
}

type Report = (code: CheckCode, path: string, span: Span, message: string) => void;

/** Seed file: schema directory and file name; `*.schema.json` describes the format of seeds. */
const SEED = /^([^/]+\/[^/]+)\/seeds\/((?:(?!\.schema\.json$)[^/])+)\.json$/;

const FILE_START: Span = { line: 0, start: 0, end: 0 };

/** Runs all checks. Findings are sorted by file and position. */
export function checkModel(model: Model, settings: CheckSettings = {}): Finding[] {
  const findings: Finding[] = [];
  const report: Report = (code, path, span, message) => {
    const severity = settings[code] ?? CHECKS[code];
    if (severity !== 'off') findings.push({ code, severity, message, path, span });
  };

  checkImports(model, report);
  for (const relation of model.relations) {
    checkSyntax(relation, report);
    checkHeader(relation, report);
    checkDefinition(relation, report);
    checkEdges(model, relation, report);
    checkForeignKeys(model, relation, report);
    checkDocumentation(model, relation, report);
    checkJsonSchemas(model, relation, report);
  }
  for (const diagram of model.diagrams) {
    checkSyntax(diagram, report);
    checkHeader(diagram, report);
    checkDiagram(model, diagram, report);
  }
  checkReadmes(model, report);
  checkSeeds(model, report);

  return findings.sort((a, b) =>
    compare(a.path, b.path) || a.span.line - b.span.line || a.span.start - b.span.start || compare(a.code, b.code));
}

// --- D2 files

function checkImports(model: Model, report: Report): void {
  for (const path of model.paths()) {
    for (const item of model.d2File(path.endsWith('.d2') ? path : '')?.imports ?? []) {
      if (!model.has(importPath(path, item))) {
        report('M002', path, item.path.span, `Imported file "${item.path.text}.d2" does not exist`);
      }
    }
  }
}

function checkSyntax({ path, file }: Relation | Diagram, report: Report): void {
  for (const problem of file.problems) report(problem.code, path, problem.span, problem.message);
}

/** The header has to be the first import, before any definition. */
function checkHeader({ path, file }: Relation | Diagram, report: Report): void {
  const index = file.imports.findIndex(item => importPath(path, item) === 'common/header.d2');
  const header = file.imports[index];
  if (!header) {
    report('M004', path, FILE_START, 'Import of "common/header" is missing');
    return;
  }
  const { line } = header.path.span;
  if (index > 0 || [...file.tables, ...file.edges].some(item => item.startLine < line)) {
    report('M004', path, header.path.span, 'Import of "common/header" must come first');
  }
}

function checkDefinition({ path, name, file, table }: Relation, report: Report): void {
  if (!table) report('M001', path, FILE_START, `File does not define table "${name}"`);
  for (const { name: declared } of file.tables) {
    if (declared.text !== name) {
      report('M001', path, declared.span, `Table "${declared.text}" does not match the file name "${name}.d2"`);
    }
  }
  if (!table) return;

  for (const { text, span } of [table, ...table.rows].flatMap(item => item.description ?? [])) {
    if (/^\p{Ll}/u.test(text)) report('M502', path, span, 'Description should start with a capital letter');
    if (text.endsWith('.')) report('M502', path, span, 'Description should not end with a period');
  }
  for (const column of columns(table)) {
    if (!column.nullability && !column.constraints.some(c => c.key === 'computed')) {
      report('M501', path, column.name.span, `Column "${column.name.text}" has neither "null" nor "not null"`);
    }
  }
}

function checkEdges(model: Model, relation: Relation, report: Report): void {
  const { path, table } = relation;
  for (const { edge, targets } of model.outgoing(relation)) {
    const { source, target } = edge;
    if (targets.length === 0) {
      report('M101', path, target.span, `Table "${target.text}" does not exist`);
    } else if (targets.length > 1) {
      report('M101', path, target.span, `Table "${target.text}" is ambiguous: ${targets.map(t => t.path).join(', ')}`);
    }
    if (!table) continue;
    if (source.text !== table.name.text) {
      report('M102', path, source.span, `Edge must start in table "${table.name.text}"`);
      continue;
    }

    const targetTable = targets.length === 1 ? targets[0]!.table : undefined;
    for (const pair of edge.columns) {
      const column = findColumn(table, pair.source.text);
      if (!column) {
        report('M103', path, pair.source.span, `Column "${pair.source.text}" does not exist in table "${source.text}"`);
      } else if (!isLogical(edge) && !column.foreignKey) {
        report('M105', path, pair.source.span, `Column "${pair.source.text}" has an edge but no "foreign_key"`);
      }
      if (targetTable && !findColumn(targetTable, pair.target.text)) {
        report('M103', path, pair.target.span, `Column "${pair.target.text}" does not exist in table "${target.text}"`);
      }
    }
  }
}

function checkForeignKeys(model: Model, relation: Relation, report: Report): void {
  const { path, table, file } = relation;
  if (!table) return;
  const edges = file.edges.filter(edge => edge.source.text === table.name.text && !isLogical(edge));

  for (const { name, foreignKey } of columns(table)) {
    if (!foreignKey) continue;
    const matching = edges.flatMap(edge => edge.columns
      .filter(pair => pair.source.text === name.text)
      .map(pair => ({ table: edge.target.text, column: pair.target.text })));
    if (matching.length === 0) {
      report('M104', path, foreignKey.span, `Foreign key "${name.text}" has no edge`);
    }

    const { target } = foreignKey;
    if (!target) {
      report('M106', path, foreignKey.span, `Foreign key "${name.text}" has no target "table.column"`);
      continue;
    }
    const written = `${target.table.text}.${target.column.text}`;
    const span = { ...target.table.span, end: target.column.span.end };
    const targets = model.resolve(target.table.text, relation);
    if (!targets.some(t => t.table && findColumn(t.table, target.column.text))) {
      report('M106', path, span, `Foreign key target "${written}" does not exist`);
    } else if (matching.length > 0
      && !matching.some(m => m.table === target.table.text && m.column === target.column.text)) {
      const expected = matching.map(m => `"${m.table}.${m.column}"`).join(', ');
      report('M106', path, span, `Foreign key target "${written}" does not match the edge to ${expected}`);
    }
  }
}

function checkJsonSchemas(model: Model, { kind, database, schema, name, path, table }: Relation, report: Report): void {
  if (kind !== 'table' || !table) return;
  for (const column of columns(table)) {
    if (!/^jsonb?\b/i.test(column.type.text)) continue;
    const base = `${name}.${column.name.text}.schema`;
    for (const file of [`${base}.json`, `${base}.md`]) {
      if (!model.has(`${database}/${schema}/json-schemes/${file}`)) {
        report('M401', path, column.name.span, `Column "${column.name.text}" has no "json-schemes/${file}"`);
      }
    }
  }
}

// --- Documentation

function checkDocumentation(model: Model, relation: Relation, report: Report): void {
  const { path, kind, name, table } = relation;
  const mdPath = documentationPath(path);
  const md = model.markdown(mdPath);
  if (!md) {
    report('M201', path, table?.name.span ?? FILE_START, `Documentation "${name}.md" does not exist`);
    return;
  }
  if (table) checkColumns(table, md, mdPath, report);
  checkRelationships(model, relation, md, mdPath, report);
  if (kind === 'view' && !findSection(md, 'Definice pohledu')?.codeLanguages.includes('sql')) {
    report('M205', mdPath, sectionSpan(md, 'Definice pohledu'), 'Section "Definice pohledu" with an "sql" block is missing');
  }
}

function checkColumns(table: Table, md: MdFile, mdPath: string, report: Report): void {
  const section = findSection(md, 'Sloupce');
  const mdTable = section?.tables[0];
  if (!mdTable) {
    report('M202', mdPath, sectionSpan(md, 'Sloupce'), 'Section "Sloupce" with a table of columns is missing');
    return;
  }

  const documented = mdTable.rows.map(row => ({ row, name: plainText(row.cells[0]?.text ?? '') }));
  const documentedNames = new Set(documented.map(d => d.name));
  const defined = new Map(table.rows.map(row => [row.name.text, row]));

  const missing = [...defined.keys()].filter(name => !documentedNames.has(name));
  if (missing.length > 0) {
    report('M202', mdPath, mdTable.header.span, `Missing in the documentation: ${missing.join(', ')}`);
  }

  const seen = new Set<string>();
  const expectedOrder = [...defined.keys()].filter(name => documentedNames.has(name));
  let orderReported = false;
  for (const { row, name } of documented) {
    const span = row.cells[0]?.span ?? row.span;
    const definition = defined.get(name);
    if (!definition) {
      report('M202', mdPath, span, `"${name}" is not defined in the D2 file`);
      continue;
    }
    if (seen.has(name)) {
      report('M202', mdPath, span, `"${name}" is documented more than once`);
      continue;
    }
    // One misplaced row shifts all the others, so only the first one is reported.
    if (!orderReported && expectedOrder[seen.size] !== name) {
      report('M202', mdPath, span, `Different order than in the D2 file, expected "${expectedOrder[seen.size]}"`);
      orderReported = true;
    }
    seen.add(name);

    const type = row.cells[1];
    if (normalizeType(plainText(type?.text ?? '')) !== normalizeType(definition.type.text)) {
      report('M203', mdPath, type?.span ?? row.span, `Type of "${name}" differs from the D2 file: "${definition.type.text}"`);
    }
    const constraints = row.cells[2];
    if (documentedNullability(constraints?.text ?? '') !== definition.nullability) {
      report('M203', mdPath, constraints?.span ?? row.span,
        `Nullability of "${name}" differs from the D2 file: ${definition.nullability ? `"${definition.nullability}"` : 'not specified'}`);
    }
  }
}

function checkRelationships(model: Model, relation: Relation, md: MdFile, mdPath: string, report: Report): void {
  const section = findSection(md, 'Vztahy');
  const documented = new Map<string, MdLink>();
  for (const line of section?.text ?? []) {
    // "- **source** → **[target](./target.md)**: free text"
    const match = /^[-*]\s+.*?→\s*/.exec(line.text);
    const link = match && findLinks(line).find(l => l.span.start - line.span.start <= match[0].length + 2);
    if (link) documented.set(resolvePath(mdPath, link.target), link);
  }

  const references = model.outgoing(relation).filter(r => r.targets.length > 0);
  for (const { edge, targets } of uniqueBy(references, r => r.edge.target.text)) {
    if (!targets.some(target => documented.has(documentationPath(target.path)))) {
      report('M204', mdPath, sectionSpan(md, 'Vztahy'), `Edge to "${edge.target.text}" is missing in section "Vztahy"`);
    }
  }
  const expected = new Set(references.flatMap(r => r.targets).map(target => documentationPath(target.path)));
  for (const [path, link] of documented) {
    if (!expected.has(path)) report('M204', mdPath, link.span, `The D2 file has no edge to "${link.text}"`);
  }
}

function checkDiagram(model: Model, { path, name, file }: Diagram, report: Report): void {
  const last = file.imports.at(-1);
  if (!last || posix.basename(importPath(path, last)) !== 'placeholders.d2') {
    report('M303', path, last?.path.span ?? FILE_START, 'The last import must be "placeholders"');
  }

  const mdPath = documentationPath(path);
  const md = model.markdown(mdPath);
  if (!md) {
    report('M301', path, FILE_START, `Documentation "${name}.md" does not exist`);
    return;
  }
  const links = listedLinks(findSection(md, 'Tabulky'), mdPath);
  const shown = new Map<string, string>();
  for (const item of file.imports) {
    const relation = model.relationAt(importPath(path, item));
    if (relation) shown.set(documentationPath(relation.path), relation.name);
  }
  for (const [target, table] of shown) {
    if (!links.has(target)) {
      report('M301', mdPath, sectionSpan(md, 'Tabulky'), `"${table}" is missing in section "Tabulky"`);
    }
  }
  for (const [target, link] of links) {
    if (!shown.has(target)) report('M301', mdPath, link.span, `"${link.text}" is not imported in the diagram`);
  }
}

function checkReadmes(model: Model, report: Report): void {
  const items = [
    ...model.relations.map(r => ({ ...r, title: r.kind === 'view' ? 'Pohledy' : 'Tabulky' })),
    ...model.diagrams.map(d => ({ ...d, title: 'Diagramy' })),
  ];
  for (const { database, schema, name, path, title } of items) {
    const readmePath = `${database}/${schema}/README.md`;
    const readme = model.markdown(readmePath);
    if (!readme) {
      report('M302', path, FILE_START, `"${name}" is not listed, "${readmePath}" does not exist`);
    } else if (!listedLinks(findSection(readme, title), readmePath).has(documentationPath(path))) {
      report('M302', readmePath, sectionSpan(readme, title), `"${name}" is missing in section "${title}"`);
    }
  }
}

// --- Seeds

interface SeedColumn {
  name: string;
  type?: unknown;
  required?: unknown;
}

function checkSeeds(model: Model, report: Report): void {
  const duplicates = checkDuplicateSeeds(model, report);
  for (const path of model.paths()) {
    const match = SEED.exec(path);
    // The name of a duplicate file does not match any table, there is no need to report that too.
    if (!match || duplicates.has(path)) continue;
    const table = model.relationAt(`${match[1]}/tables/${match[2]}.d2`)?.table;
    if (!table) {
      report('M402', path, FILE_START, `Table "${match[2]}" does not exist`);
      continue;
    }

    const text = model.text(path)!;
    const seed = readSeedColumns(text);
    if (!seed) {
      report('M402', path, FILE_START, 'File is not valid JSON or has no "table.schema.columns"');
      continue;
    }
    checkSeedColumns(table, seed, name => locateSeedColumn(text, name), (span, message) => report('M402', path, span, message));
  }
}

/** A table can have only one seed. Returns the surplus files. */
function checkDuplicateSeeds(model: Model, report: Report): Set<string> {
  const seeds = model.paths().flatMap(path => {
    const match = SEED.exec(path);
    const table = match && readSeed(model.text(path)!)?.name;
    return typeof table === 'string' ? [{ path, schema: match![1]!, file: match![2]!, table }] : [];
  });
  const duplicates = new Set<string>();
  for (const { path, schema, file, table } of seeds) {
    const others = seeds.filter(seed => seed.path !== path && seed.schema === schema && seed.table === table);
    // The file named after the table is the right one.
    if (others.length === 0 || file === table) continue;
    duplicates.add(path);
    report('M403', path, locateName(model.text(path)!, table, 0) ?? FILE_START,
      `Table "${table}" has more than one seed: ${others.map(seed => posix.basename(seed.path)).join(', ')}`);
  }
  return duplicates;
}

function checkSeedColumns(
  table: Table, seed: SeedColumn[], locate: (name: string) => Span, report: (span: Span, message: string) => void,
): void {
  const defined = columns(table);
  const seedNames = seed.map(column => column.name);
  const missing = defined.map(c => c.name.text).filter(name => !seedNames.includes(name));
  if (missing.length > 0) report(locate(''), `Missing columns: ${missing.join(', ')}`);

  for (const { name, type, required } of seed) {
    const column = findColumn(table, name);
    if (!column) {
      report(locate(name), `Column "${name}" does not exist in the table`);
      continue;
    }
    if (typeof type !== 'string' || normalizeType(type) !== normalizeType(column.type.text)) {
      report(locate(name), `Type of "${name}" differs from the D2 file: "${column.type.text}"`);
    }
    if ((required === true) !== (column.nullability === 'not null')) {
      report(locate(name), `"required" of "${name}" does not match "${column.nullability ?? ''}" in the D2 file`);
    }
  }

  const actual = seedNames.filter(name => findColumn(table, name));
  const expected = defined.map(c => c.name.text).filter(name => seedNames.includes(name));
  const misplaced = actual.findIndex((name, i) => name !== expected[i]);
  if (misplaced >= 0) {
    report(locate(actual[misplaced]!), `Different column order than in the D2 file, expected "${expected[misplaced] ?? ''}"`);
  }
}

function readSeedColumns(text: string): SeedColumn[] | undefined {
  const list = readSeed(text)?.schema?.columns;
  const valid = Array.isArray(list) && list.every(column => typeof column?.name === 'string');
  return valid ? list : undefined;
}

/** Returns the `table` object of the seed, or undefined when the file is not valid JSON. */
function readSeed(text: string): { name?: unknown; schema?: { columns?: unknown } } | undefined {
  try {
    return JSON.parse(text.replace(/^\uFEFF/, ''))?.table ?? undefined;
  } catch {
    return undefined;
  }
}

/** Finds the column definition in the JSON text, or the list of columns when it is not found. */
function locateSeedColumn(text: string, name: string): Span {
  const lines = text.split(/\r\n|\r|\n/);
  const list = Math.max(0, lines.findIndex(line => line.includes('"columns"')));
  const found = name === '' ? undefined : locateName(text, name, list);
  if (found) return found;
  const start = Math.max(0, lines[list]!.indexOf('"columns"'));
  return { line: list, start, end: Math.min(lines[list]!.length, start + '"columns"'.length) };
}

/** Finds the value of `"name": "…"` in the JSON text. */
function locateName(text: string, name: string, fromLine: number): Span | undefined {
  const lines = text.split(/\r\n|\r|\n/);
  for (let line = fromLine; line < lines.length; line++) {
    for (const match of lines[line]!.matchAll(/"name"\s*:\s*"([^"]*)"/g)) {
      if (match[1] !== name) continue;
      const start = match.index + match[0].length - 1 - name.length;
      return { line, start, end: start + name.length };
    }
  }
  return undefined;
}

// --- Helpers

function columns(table: Table): Row[] {
  return table.rows.filter(row => row.kind === 'column');
}

function findColumn(table: Table, name: string): Row | undefined {
  return table.rows.find(row => row.kind === 'column' && row.name.text === name);
}

function documentationPath(d2Path: string): string {
  return d2Path.replace(/\.d2$/, '.md');
}

/** Position of the section heading, or of the document title when there is no such section. */
function sectionSpan(md: MdFile, title: string): Span {
  return (findSection(md, title) ?? md.sections[0])?.heading.span ?? FILE_START;
}

/** Links that identify the listed items: the first column of the table, or the start of bullet points. */
function listedLinks(section: MdSection | undefined, mdPath: string): Map<string, MdLink> {
  const cells = section?.tables[0]?.rows.flatMap(row => row.cells[0] ?? []);
  const links = (cells ?? section?.text ?? []).flatMap(token => findLinks(token)[0] ?? []);
  return new Map(links.map(link => [resolvePath(mdPath, link.target), link]));
}

/** Whitespace around punctuation has no meaning: `numeric(10,2)` equals `numeric(10, 2)`. */
function normalizeType(type: string): string {
  return type.replace(/\s+/g, ' ').replace(/ ?([(),]) ?/g, '$1').trim();
}

function documentedNullability(constraints: string): 'null' | 'not null' | undefined {
  const items = constraints.split(/[,;]/).map(item => plainText(item.trim()).toLowerCase());
  return items.includes('not null') ? 'not null' : items.includes('null') ? 'null' : undefined;
}

function uniqueBy<T>(items: T[], key: (item: T) => string): T[] {
  return [...new Map(items.map(item => [key(item), item])).values()];
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
