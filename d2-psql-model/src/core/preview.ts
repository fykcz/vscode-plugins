import type { Relation, Diagram, Model } from './model';
import { importPath } from './model';

/** Input of the `d2` program: a self-contained copy of the files needed to draw one picture. */
export interface PreviewSource {
  title: string;
  /** Path of the file to draw, one of `files`. */
  entry: string;
  /** Contents by path relative to the model root. */
  files: Map<string, string>;
  /** Tables that can appear in the picture, by the name used in D2. */
  relations: Map<string, Relation>;
}

const NEIGHBORHOOD_FILE = 'neighborhood.d2';

export function diagramSource(model: Model, diagram: Diagram): PreviewSource {
  const files = new Map<string, string>();
  addWithImports(model, files, diagram.path);

  const shown = diagram.file.imports.flatMap(item => model.relationAt(importPath(diagram.path, item)) ?? []);
  const relations = new Map(shown.map(relation => [relation.name, relation]));
  // Edges also lead to tables that are not imported; those are drawn as placeholders.
  for (const { edge, targets } of shown.flatMap(relation => model.outgoing(relation))) {
    if (targets[0] && !relations.has(edge.target.text)) relations.set(edge.target.text, targets[0]);
  }
  return { title: diagram.name, entry: diagram.path, files, relations };
}

/** The table with all tables it refers to and all tables that refer to it. */
export function neighborhoodSource(model: Model, relation: Relation): PreviewSource {
  const shown = neighborhood(model, relation);
  const files = new Map<string, string>();
  for (const { path } of shown) addWithImports(model, files, path);
  for (const item of shown) files.set(item.path, withoutOuterEdges(model, item, shown));

  const imports = ['common/header.d2', ...[...shown].map(item => item.path)].filter(path => files.has(path));
  files.set(NEIGHBORHOOD_FILE, imports.map(path => `...@${path.replace(/\.d2$/, '')}\n`).join(''));
  return {
    title: `${relation.name} – neighborhood`,
    entry: NEIGHBORHOOD_FILE,
    files,
    relations: new Map([...shown].map(item => [item.name, item])),
  };
}

export function neighborhood(model: Model, relation: Relation): Set<Relation> {
  return new Set([
    relation,
    ...model.outgoing(relation).flatMap(reference => reference.targets),
    ...model.incoming(relation).map(reference => reference.source),
  ]);
}

/**
 * Marks tables in the SVG with `data-table`, so that the preview can react to clicks.
 * D2 stores the name of every shape as a Base64 encoded class.
 */
export function markTables(svg: string, names: ReadonlySet<string>): string {
  return svg.replace(/<g class="([A-Za-z0-9+/]+={0,2})(?=[ "])/g, (group, encoded: string) => {
    const name = Buffer.from(encoded, 'base64').toString('utf8');
    return names.has(name) ? `<g data-table="${escapeAttribute(name)}" class="${encoded}` : group;
  });
}

function addWithImports(model: Model, files: Map<string, string>, path: string): void {
  const text = model.text(path);
  if (text === undefined || files.has(path)) return;
  files.set(path, text);
  for (const item of model.d2File(path)?.imports ?? []) addWithImports(model, files, importPath(path, item));
}

/** Text of the file without edges to tables outside the picture, which would be drawn as extra shapes. */
function withoutOuterEdges(model: Model, relation: Relation, shown: ReadonlySet<Relation>): string {
  const lines = model.text(relation.path)!.split(/\r\n|\r|\n/);
  for (const { edge, targets } of model.outgoing(relation)) {
    if (!targets.some(target => shown.has(target))) lines.fill('', edge.startLine, edge.endLine + 1);
  }
  return lines.join('\n');
}

function escapeAttribute(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}
