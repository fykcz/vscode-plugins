import type { LineEdit } from './documentation';
import { findLinks, findSection, parseMarkdown, plainText, type MdRow } from './markdown';
import { importPath, resolvePath, type Model, type Schema } from './model';
import type { Documents, Renaming, TextChange } from './rename';

export interface NewSchema extends Schema {
  description: string;
}

export interface SchemaCreation {
  /** Contents of the new files by path relative to the model root. */
  files: Map<string, string>;
  /** Change of the existing common README with an overview of schemas. */
  readme?: { path: string; edit: LineEdit };
}

const COMMON_README = 'README.md';
/** Directories in the model root that cannot be a database. */
const RESERVED = ['common', 'dist', 'node_modules'];

/** `directories` are the existing ones in the model root. Windows does not distinguish the case of names. */
export function validateDatabaseName(name: string, directories: string[]): string | undefined {
  if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(name)) return 'Use letters without diacritics, digits and underscores, starting with a letter';
  const existing = [...RESERVED, ...directories].find(item => item.toLowerCase() === name.toLowerCase());
  return existing && `Directory "${existing}" ${RESERVED.includes(existing) ? 'is reserved' : 'already exists'}`;
}

/** `directories` are the existing ones in the directory of the database. */
export function validateSchemaName(name: string, directories: string[]): string | undefined {
  if (!/^[a-z][a-z0-9_]*$/.test(name)) return 'Use lowercase letters, digits and underscores, starting with a letter';
  if (RESERVED.includes(name)) return `Directory "${name}" is reserved`;
  return directories.some(item => item.toLowerCase() === name) ? `Schema "${name}" already exists` : undefined;
}

/** Directories of a schema and its README. Empty directories have `.gitkeep`, Git would not keep them otherwise. */
export function createSchema({ database, schema, description }: NewSchema, commonReadme?: string, eol = '\n'): SchemaCreation {
  const base = `${database}/${schema}`;
  const files = new Map(['diagrams', 'tables', 'views'].map(name => [`${base}/${name}/.gitkeep`, '']));
  files.set(`${base}/README.md`, [
    `# Model — ${database}, schéma ${schema}`, '',
    `Adresář obsahuje datový model DB schématu \`${schema}\` databáze \`${database}\`.`,
    ...(commonReadme === undefined ? [] : ['', 'Přehled databází a schémat je ve [společném README](../../README.md).']),
    '',
  ].join(eol));
  const edit = commonReadme === undefined ? undefined
    : addToOverview(commonReadme, { database, schema, description: description.trim() });
  return { files, readme: edit && { path: COMMON_README, edit } };
}

/** Shared files of a new model. */
export function createCommonFiles(): Map<string, string> {
  return new Map([
    ['common/header.d2', HEADER],
    ['common/styles.d2', STYLES],
    ['common/placeholders.d2', PLACEHOLDERS],
  ]);
}

export function createCommonReadme({ database, schema, description }: NewSchema): string {
  return [
    '# Datový model', '',
    '## Databáze a schémata', '',
    '| Databáze | Schéma | Obsah |',
    '|---|---|---|',
    `| \`${database}\` | [${schema}](./${database}/${schema}/README.md) | ${escapeCell(description.trim())} |`,
    '',
  ].join('\n');
}

/** Renames the directory of the database and every mention of it in the documentation, except for web addresses. */
export function planDatabaseRename(model: Model, database: string, name: string, documents: Documents): Renaming {
  const changes: TextChange[] = [];
  const add = (path: string, line: number, start: number) =>
    changes.push({ path, span: { line, start, end: start + database.length }, text: name, kind: 'model' });
  const isInside = (path: string) => path.startsWith(`${database}/`);

  for (const [path, text] of documents) {
    lines(text).forEach((line, number) => {
      const addresses = [...line.matchAll(/\b[a-z][a-z0-9+.-]*:\/\/[^\s)>"]+/gi)];
      for (const { index } of line.matchAll(new RegExp(`(?<![\\p{L}\\p{N}_])${database}(?![\\p{L}\\p{N}_])`, 'gu'))) {
        if (!addresses.some(item => item.index <= index && index < item.index + item[0].length)) add(path, number, index);
      }
    });
  }
  for (const path of model.paths()) {
    for (const item of model.d2File(path.endsWith('.d2') ? path : '')?.imports ?? []) {
      const { text, span } = item.path;
      const line = lines(model.text(path)!)[span.line]!;
      const index = segmentIndex(text, database);
      if (index >= 0 && isInside(importPath(path, item))) add(path, span.line, line.indexOf(text, span.start) + index);
    }
    if (!path.endsWith('.json')) continue;
    lines(model.text(path)!).forEach((line, number) => {
      for (const match of line.matchAll(/"([^":\s]+\/[^":\s]+)"/g)) {
        const index = segmentIndex(match[1]!, database);
        if (index >= 0 && isInside(resolvePath(path, match[1]!))) add(path, number, match.index + 1 + index);
      }
    });
  }
  return { changes, files: [{ from: database, to: name }] };
}

/** Adds a row after the last schema of the same database, otherwise at the end of the table. */
function addToOverview(text: string, { database, schema, description }: NewSchema): LineEdit | undefined {
  const target = (row: MdRow) => row.cells.flatMap(findLinks)
    .map(link => /^([^/]+)\/[^/]+\/README\.md$/.exec(resolvePath(COMMON_README, link.target))?.[1]).find(Boolean);
  const file = parseMarkdown(text);
  const tables = file.sections.flatMap(section => section.tables);
  const table = tables.find(({ rows }) => rows.some(target)) ?? findSection(file, 'Databáze a schémata')?.tables[0];
  if (!table) return undefined;

  const sameDatabase = table.rows.filter(row => target(row) === database).at(-1);
  const template = sameDatabase ?? table.rows.filter(target).at(-1);
  const link = `[${schema}](./${database}/${schema}/README.md)`;
  const cells = template
    ? template.cells.map((cell, i) => {
      if (findLinks(cell).length > 0) return link;
      if (plainText(cell.text) === target(template)) return cell.text.replace(target(template)!, database);
      return i === template.cells.length - 1 ? escapeCell(description) : '';
    })
    : [`\`${database}\``, link, escapeCell(description)];
  const line = (sameDatabase ?? table.rows.at(-1))?.span.line ?? table.header.span.line + 1;
  return { start: line + 1, end: line + 1, lines: [`| ${cells.join(' | ')} |`] };
}

/** Position of a whole directory name in a relative path. */
function segmentIndex(path: string, name: string): number {
  return path.startsWith(`${name}/`) ? 0 : path.indexOf(`/${name}/`) + 1 || -1;
}

function lines(text: string): string[] {
  return text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/);
}

function escapeCell(text: string): string {
  return text.replace(/\|/g, '\\|');
}

const HEADER = `# Společná hlavička všech tabulek, pohledů a diagramů
vars: {
  d2-config: {
    layout-engine: elk
  }
}

direction: down

...@./styles
`;

const PLACEHOLDERS = `# Cíle vazeb, které v diagramu nejsou jako tabulka. Importuje se na konci diagramu.
***: {
  &shape: rectangle
  class: placeholder
}
`;

const MANY_TO_ONE = `
    source-arrowhead: * {shape: cf-many}
    target-arrowhead: 1 {shape: cf-one-required}`;
const ONE_TO_ONE = `
    source-arrowhead: 1 {shape: cf-one-required}
    target-arrowhead: 1 {shape: cf-one-required}`;

const STYLES = `classes: {
  # Tabulky
  list: {style.stroke: orange}
  view: {style.fill: green}
  hypertable: {style.fill: purple}
  placeholder: {style.fill: lightblue}

  # Vazby
  many_to_one: {${MANY_TO_ONE}
  }
  one_to_many: {
    source-arrowhead: 1 {shape: cf-one-required}
    target-arrowhead: * {shape: cf-many}
  }
  one_to_one: {${ONE_TO_ONE}
  }
  one_to_one_opt: {
    source-arrowhead: 0..1 {shape: cf-one}
    target-arrowhead: 1 {shape: cf-one-required}
  }
  inherits: {
    style.stroke: green${ONE_TO_ONE}
  }
  link_to_list_item: {
    style.stroke: red${MANY_TO_ONE}
  }
  logical_fk: {
    style.stroke-dash: 3${MANY_TO_ONE}
  }
  logical_fk_one: {
    style.stroke-dash: 3${ONE_TO_ONE}
  }
}
`;
