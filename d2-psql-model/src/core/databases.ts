import type { LineEdit } from './documentation';
import { findLinks, findSection, parseMarkdown, plainText, type MdRow } from './markdown';
import { resolvePath, type Schema } from './model';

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
