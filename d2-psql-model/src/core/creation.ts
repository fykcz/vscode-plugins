import { parseD2 } from './parser';
import { documentationRows, type LineEdit } from './documentation';
import { findLinks, findSection, parseMarkdown, type MdSection } from './markdown';
import { resolvePath, type Model, type Relation, type Schema } from './model';

export interface NewRelation extends Schema {
  kind: Relation['kind'];
  name: string;
  description: string;
  /** Adds created_at, created_by, updated_at and updated_by to a table. */
  hasAuditColumns: boolean;
}

export interface Creation {
  /** Contents of the new files by path relative to the model root. */
  files: Map<string, string>;
  /** Change of the existing schema README; when there is none, the README is among the new files. */
  readme?: { path: string; edit: LineEdit };
  /** `.gitkeep` that keeps the directory in Git only until it has its first file. It may not exist. */
  gitkeep: string;
  d2Path: string;
}

const AUDIT_COLUMNS = [
  'created_at: timestamp with time zone {constraint: [not null]}',
  'created_by: uuid {constraint: [not null]}',
  'updated_at: timestamp with time zone {constraint: [not null]}',
  'updated_by: uuid {constraint: [not null]}',
];
/** Sections of the README in their usual order. */
const README_SECTIONS = ['Tabulky', 'Pohledy', 'Diagramy'];

export function schemasOf(model: Model): Schema[] {
  const schemas = new Map<string, Schema>();
  for (const { database, schema } of [...model.relations, ...model.diagrams]) {
    schemas.set(`${database}/${schema}`, { database, schema });
  }
  return [...schemas].sort(([a], [b]) => a.localeCompare(b)).map(([, schema]) => schema);
}

/** Returns a reason why the name cannot be used. */
export function validateName(model: Model, { database, schema }: Schema, kind: Relation['kind'], name: string): string | undefined {
  if (!/^[a-z][a-z0-9_]*$/.test(name)) return 'Use lowercase letters, digits and underscores, starting with a letter';
  if (kind === 'view' && !name.endsWith('_view')) return 'Name of a view must end with "_view"';
  const isUsed = ['tables', 'views'].some(directory =>
    ['d2', 'md'].some(extension => model.has(`${database}/${schema}/${directory}/${name}.${extension}`)));
  return isUsed ? `"${name}" already exists in ${database}/${schema}` : undefined;
}

/** The same rules as check M502. */
export function validateDescription(description: string): string | undefined {
  const text = description.trim();
  if (text === '') return 'Enter a short description';
  if (/^\p{Ll}/u.test(text)) return 'Start with a capital letter';
  return text.endsWith('.') ? 'Do not end with a period' : undefined;
}

export function createRelation(model: Model, relation: NewRelation): Creation {
  const { database, schema, kind, name } = relation;
  const description = relation.description.trim();
  const directory = kind === 'view' ? 'views' : 'tables';
  const base = `${database}/${schema}/${directory}`;
  const d2 = definition(relation, description);
  const eol = model.text('common/header.d2')?.includes('\r\n') ? '\r\n' : '\n';
  const files = new Map<string, string>();
  const add = (path: string, lines: string[]) => files.set(path, lines.join(eol) + eol);

  add(`${base}/${name}.d2`, d2);
  add(`${base}/${name}.md`, [
    `# ${name}`, '',
    `${description}.`, '',
    `${kind === 'view' ? 'Struktura pohledu' : 'Definice tabulky'}: [${name}.d2](./${name}.d2)`, '',
    '## Sloupce', '',
    ...documentationRows(parseD2(d2.join('\n')).tables[0]!), '',
    '## Účel', '',
    `TODO: Podrobněji popsat, k čemu ${kind === 'view' ? 'pohled' : 'tabulka'} slouží.`,
    ...(kind === 'view' ? ['', '## Definice pohledu', '', '```sql', '-- TODO', '```'] : []),
  ]);

  const creation: Creation = { files, gitkeep: `${base}/.gitkeep`, d2Path: `${base}/${name}.d2` };
  const title = kind === 'view' ? 'Pohledy' : 'Tabulky';
  const item = `| [${name}](./${directory}/${name}.md) | ${description.replace(/\|/g, '\\|')} |`;
  const table = [`| ${kind === 'view' ? 'Pohled' : 'Tabulka'} | Popis |`, '|---|---|', item];
  const readmePath = `${database}/${schema}/README.md`;
  const readme = model.text(readmePath);
  if (readme === undefined) {
    add(readmePath, [`# Model — ${database}, schéma ${schema}`, '', `## ${title}`, '', ...table]);
  } else {
    creation.readme = { path: readmePath, edit: addToReadme(readme, readmePath, title, name, item, table) };
  }
  return creation;
}

function definition({ kind, name, hasAuditColumns }: NewRelation, description: string): string[] {
  const columns = kind === 'view'
    ? ['id: uuid {constraint: [not null]}']
    : ['id: uuid {constraint: [not null; default: uuid_generate_v7(); primary_key]}', ...(hasAuditColumns ? AUDIT_COLUMNS : [])];
  return [
    '...@../../../common/header', '',
    `${name}: { # ${description}`,
    '  shape: sql_table',
    ...(kind === 'view' ? ['  class: view'] : []),
    ...columns.map(column => `  ${column}`),
    '}',
  ];
}

/** Puts the item before the first one that follows it alphabetically, otherwise at the end of the list. */
function addToReadme(
  text: string, path: string, title: string, name: string, item: string, table: string[],
): LineEdit {
  const file = parseMarkdown(text);
  const insert = (line: number, lines: string[]): LineEdit => ({ start: line, end: line, lines });

  const section = findSection(file, title);
  if (!section) {
    const following = README_SECTIONS.slice(README_SECTIONS.indexOf(title) + 1);
    const next = file.sections.find(({ level, heading }) => level === 2 && following.includes(heading.text));
    if (next) return insert(next.heading.span.line, [`## ${title}`, '', ...table, '']);
    // The last line is empty when the file ends with a line break.
    const lines = text.split(/\r\n|\r|\n/);
    const end = lines.at(-1) === '' ? lines.length - 1 : lines.length;
    return insert(end, ['', `## ${title}`, '', ...table]);
  }

  const items = listItems(section, path);
  if (items.length === 0) {
    const existing = section.tables[0];
    return existing
      ? insert(existing.header.span.line + 2, [item])
      : insert(section.heading.span.line + 1, ['', ...table]);
  }
  const next = items.find(other => other.name.localeCompare(name) > 0);
  const last = items.at(-1)!;
  const isTable = section.tables.length > 0;
  const line = isTable ? item : item.replace(/^\| (\[.*?\]\(.*?\)) \| (.*) \|$/, '- $1 – $2');
  return insert(next ? next.line : last.line + 1, [line]);
}

function listItems(section: MdSection, path: string): { name: string; line: number }[] {
  const tokens = section.tables[0]?.rows.flatMap(row => row.cells[0] ?? []) ?? section.text;
  return tokens.flatMap(token => {
    const target = findLinks(token)[0]?.target;
    const name = target && /([^/]+)\.md$/.exec(resolvePath(path, target))?.[1];
    return name ? [{ name, line: token.span.line }] : [];
  });
}
