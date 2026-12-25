import type { Row, Span, Token } from './d2';
import { importPath, type Diagram, type Model, type Relation } from './model';

export interface Position {
  line: number;
  character: number;
}

export interface Location {
  /** Path relative to the model root. */
  path: string;
  span: Span;
}

/** What a place in a D2 file refers to. An ambiguous table name refers to several tables. */
export type Symbol =
  | { kind: 'relation'; span: Span; relations: Relation[] }
  | { kind: 'row'; span: Span; rows: { relation: Relation; row: Row }[] };

export interface Definition {
  /** The text the definition was requested from. */
  origin: Span;
  targets: Location[];
}

const FILE_START: Span = { line: 0, start: 0, end: 0 };

export function symbolAt(model: Model, path: string, position: Position): Symbol | undefined {
  const file = model.d2File(path);
  if (!file) return undefined;
  const at = (token: Token) => covers(token.span, position);

  for (const item of file.imports) {
    if (at(item.path)) return relationSymbol(item.path, model.relationAt(importPath(path, item)));
  }

  const own = model.relationAt(path);
  if (!own?.table) return undefined;
  if (at(own.table.name)) return relationSymbol(own.table.name, own);
  for (const row of own.table.rows) {
    if (at(row.name)) return { kind: 'row', span: row.name.span, rows: [{ relation: own, row }] };
    const target = row.foreignKey?.target;
    if (!target) continue;
    if (at(target.table)) return relationSymbol(target.table, ...model.resolve(target.table.text, own));
    if (at(target.column)) return columnSymbol(target.column, model.resolve(target.table.text, own));
  }

  for (const { edge, targets } of model.outgoing(own)) {
    if (at(edge.source) && edge.source.text === own.table.name.text) return relationSymbol(edge.source, own);
    if (at(edge.target)) return relationSymbol(edge.target, ...targets);
    for (const { source, target } of edge.columns) {
      if (at(source)) return columnSymbol(source, [own]);
      if (at(target)) return columnSymbol(target, targets);
    }
  }
  return undefined;
}

export function definitionAt(model: Model, path: string, position: Position): Definition | undefined {
  const file = model.d2File(path);
  for (const item of file?.imports ?? []) {
    const imported = importPath(path, item);
    // Shared files such as the header do not define a table.
    if (covers(item.path.span, position) && !model.relationAt(imported)) {
      return model.has(imported) ? { origin: item.path.span, targets: [{ path: imported, span: FILE_START }] } : undefined;
    }
  }

  // The whole "table.column" in a constraint leads to the column.
  for (const { foreignKey } of model.relationAt(path)?.table?.rows ?? []) {
    const target = foreignKey?.target;
    if (!target) continue;
    const origin = { ...target.table.span, end: target.column.span.end };
    if (!covers(origin, position)) continue;
    const relations = model.resolve(target.table.text, model.relationAt(path)!);
    const columns = columnSymbol(target.column, relations);
    return definition(origin, columns ? symbolLocations(columns) : relations.map(relationLocation));
  }

  const symbol = symbolAt(model, path, position);
  return symbol && definition(symbol.span, symbolLocations(symbol));
}

/** All places that mention the table: edges, foreign key constraints and imports in diagrams. */
export function referencesTo(model: Model, relation: Relation): Location[] {
  const constraints = model.relations.flatMap(source => (source.table?.rows ?? []).flatMap(row => {
    const table = row.foreignKey?.target?.table;
    return table && model.resolve(table.text, source).includes(relation) ? [{ path: source.path, span: table.span }] : [];
  }));
  const imports = model.diagramsOf(relation).flatMap(diagram => diagram.file.imports
    .filter(item => importPath(diagram.path, item) === relation.path)
    .map(item => ({ path: diagram.path, span: item.path.span })));
  return [...incomingLocations(model, relation), ...constraints, ...imports];
}

/** Places of the edges leading to the table. */
export function incomingLocations(model: Model, relation: Relation): Location[] {
  return model.incoming(relation).map(({ source, edge }) => ({ path: source.path, span: edge.target.span }));
}

export function relationLocation(relation: Relation): Location {
  return { path: relation.path, span: relation.table?.name.span ?? FILE_START };
}

export function diagramLocation(diagram: Diagram): Location {
  return { path: diagram.path, span: FILE_START };
}

/** Existing files that belong to a table, view or diagram. */
export function relatedFiles(model: Model, { database, schema, name, path }: Relation | Diagram) {
  const documentation = path.replace(/\.d2$/, '.md');
  const seed = `${database}/${schema}/seeds/${name}.json`;
  const schemas = `${database}/${schema}/json-schemes/${name}.`;
  return {
    documentation: model.has(documentation) ? documentation : undefined,
    seed: model.has(seed) ? seed : undefined,
    jsonSchemas: model.paths().filter(file => file.startsWith(schemas)),
  };
}

/** The documentation of a D2 file, or the D2 file of a documentation. The file may not exist. */
export function counterpart(path: string): string | undefined {
  const match = /^([^/]+\/[^/]+\/(?:tables|views|diagrams)\/[^/]+)\.(d2|md)$/.exec(path);
  return match ? `${match[1]}.${match[2] === 'd2' ? 'md' : 'd2'}` : undefined;
}

/** Escapes Markdown and HTML in a description, but keeps `code`. */
export function descriptionToMarkdown(description: string): string {
  return description
    .split(/(`[^`]+`)/)
    .map((part, i) => i % 2 === 1 ? part : part.replace(/[\\`*_{}[\]()#+\-.!|<>~&]/g, '\\$&'))
    .join('');
}

function relationSymbol(token: Token, ...relations: (Relation | undefined)[]): Symbol | undefined {
  const known = relations.filter(relation => relation !== undefined);
  return known.length > 0 ? { kind: 'relation', span: token.span, relations: known } : undefined;
}

function columnSymbol(token: Token, relations: Relation[]): Symbol | undefined {
  const rows = relations.flatMap(relation => (relation.table?.rows ?? [])
    .filter(row => row.kind === 'column' && row.name.text === token.text)
    .map(row => ({ relation, row })));
  return rows.length > 0 ? { kind: 'row', span: token.span, rows } : undefined;
}

function symbolLocations(symbol: Symbol): Location[] {
  return symbol.kind === 'relation'
    ? symbol.relations.map(relationLocation)
    : symbol.rows.map(({ relation, row }) => ({ path: relation.path, span: row.name.span }));
}

function definition(origin: Span, targets: Location[]): Definition | undefined {
  return targets.length > 0 ? { origin, targets } : undefined;
}

function covers(span: Span, { line, character }: Position): boolean {
  return span.line === line && span.start <= character && character <= span.end;
}
