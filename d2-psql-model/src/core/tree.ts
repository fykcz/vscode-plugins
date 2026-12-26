import { posix } from 'node:path';
import type { Edge } from './d2';
import type { Diagram, Model, Relation, Schema } from './model';
import { diagramLocation, relatedFiles, relationLocation, type Location } from './navigation';

export type TreeNodeKind =
  'database' | 'schema' | 'diagrams' | 'diagram' | 'table' | 'view' | 'outgoing' | 'incoming' | 'seed';

export interface TreeNode {
  /** Unique within the model and stable between updates. */
  id: string;
  kind: TreeNodeKind;
  label: string;
  description?: string;
  tooltip?: string;
  /** Place to open. An edge leads to the table at its other end. */
  location?: Location;
  /** The table or diagram shown by the node; missing for edges, seeds and groups. */
  item?: Relation | Diagram;
  /** The edge leads to a table that does not exist. */
  broken?: boolean;
  children: TreeNode[];
}

/**
 * Database → schema → diagrams, tables and views → edges and the seed.
 * The filter keeps tables, views and diagrams whose name contains the text.
 */
export function buildTree(model: Model, filter = ''): TreeNode[] {
  const wanted = filter.trim().toLowerCase();
  const matches = ({ name }: { name: string }) => name.toLowerCase().includes(wanted);
  const relations = model.relations.filter(matches).sort(byName);
  const diagrams = model.diagrams.filter(matches).sort(byName);

  // Without a filter also the schemas that have nothing in them yet.
  const all: Schema[] = wanted === '' ? model.schemas : [...relations, ...diagrams];
  return unique(all.map(item => item.database)).map(database => ({
    id: database,
    kind: 'database',
    label: database,
    children: unique(all.filter(item => item.database === database).map(item => item.schema)).map(schema => {
      const id = `${database}/${schema}`;
      const here = (item: Schema) => item.database === database && item.schema === schema;
      const shown = diagrams.filter(here);
      const folder: TreeNode = { id: `${id}/diagrams`, kind: 'diagrams', label: 'diagrams', children: shown.map(diagramNode) };
      return {
        id,
        kind: 'schema',
        label: schema,
        children: [...(shown.length > 0 ? [folder] : []), ...relations.filter(here).map(item => relationNode(model, item))],
      };
    }),
  }));
}

function diagramNode(diagram: Diagram): TreeNode {
  return {
    id: diagram.path,
    kind: 'diagram',
    label: diagram.name,
    location: diagramLocation(diagram),
    item: diagram,
    children: [],
  };
}

function relationNode(model: Model, relation: Relation): TreeNode {
  const outgoing = model.outgoing(relation).flatMap(({ edge, targets }, i): TreeNode[] => {
    const id = `${relation.path}>${i}`;
    if (targets.length === 0) {
      const location = { path: relation.path, span: edge.target.span };
      return [{ ...edgeNode(id, 'outgoing', edge), label: edge.target.text, location, broken: true }];
    }
    return targets.map(target => ({
      ...edgeNode(`${id}:${target.path}`, 'outgoing', edge),
      label: qualifiedName(target, relation),
      location: relationLocation(target),
    }));
  });
  const incoming = model.incoming(relation).map(({ source, edge }, i): TreeNode => ({
    ...edgeNode(`${relation.path}<${i}`, 'incoming', edge),
    label: qualifiedName(source, relation),
    location: relationLocation(source),
  }));
  const { seed } = relatedFiles(model, relation);
  const seeds: TreeNode[] = seed === undefined ? [] : [{
    id: `${relation.path}#seed`,
    kind: 'seed',
    label: posix.basename(seed),
    description: 'seed',
    location: { path: seed, span: { line: 0, start: 0, end: 0 } },
    children: [],
  }];
  return {
    id: relation.path,
    kind: relation.kind,
    label: relation.name,
    tooltip: relation.table?.description?.text,
    location: relationLocation(relation),
    item: relation,
    children: [...outgoing, ...incoming, ...seeds],
  };
}

function edgeNode(id: string, kind: 'outgoing' | 'incoming', edge: Edge) {
  return {
    id,
    kind,
    description: edge.columns.map(column => column.source.text).join(', '),
    tooltip: `${edge.source.text} → ${edge.target.text}: ${edge.label?.text.replace('\\n', ', ') ?? ''}`,
    children: [],
  };
}

/** The schema is shown only when it differs from the schema of the table the edge is listed under. */
function qualifiedName({ database, schema, name }: Relation, from: Schema): string {
  if (database !== from.database) return `${database}/${schema}/${name}`;
  return schema === from.schema ? name : `${schema}/${name}`;
}

function unique(items: string[]): string[] {
  return [...new Set(items)].sort((a, b) => a.localeCompare(b));
}

function byName(a: { name: string }, b: { name: string }): number {
  return a.name.localeCompare(b.name);
}
