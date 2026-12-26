import { posix } from 'node:path';
import type { D2File, Edge, Import, Table } from './d2';
import { parseMarkdown, type MdFile } from './markdown';
import { parseD2 } from './parser';

export interface Schema {
  database: string;
  schema: string;
}

/** A table or a view. The database, schema and name come from the path of its file. */
export interface Relation extends Schema {
  kind: 'table' | 'view';
  name: string;
  /** Path of the D2 file, relative to the model root, with forward slashes. */
  path: string;
  file: D2File;
  /** Missing when the file does not define any table. */
  table?: Table;
}

export interface Diagram extends Schema {
  name: string;
  path: string;
  file: D2File;
}

/** Edge together with the tables its target name may refer to. */
export interface Reference {
  source: Relation;
  edge: Edge;
  /** One item normally, none when the target is unknown, more when it is ambiguous. */
  targets: Relation[];
}

const D2_OBJECT = /^([^/]+)\/([^/]+)\/(tables|views|diagrams)\/([^/]+)\.d2$/;
const MODEL_FILE = /^(?:[^/]+\/[^/]+\/(?:README\.md|(?:tables|views|diagrams|json-schemes|seeds)\/(?:[^/]+\.(?:d2|md|json)|\.gitkeep))|.*\.d2)$/;
const IN_SCHEMA = /^([^/]+)\/([^/]+)\/(?:tables|views|diagrams)\//;

interface Derived {
  relations: Relation[];
  diagrams: Diagram[];
  byName: Map<string, Relation[]>;
  outgoing: Map<Relation, Reference[]>;
  incoming: Map<Relation, Reference[]>;
  diagramsOf: Map<Relation, Diagram[]>;
}

/**
 * In-memory index of one model. It does not touch the disk: the caller supplies file contents,
 * which lets the editor use unsaved text. Only a changed file is parsed again.
 */
export class Model {
  private readonly texts = new Map<string, string>();
  private readonly d2 = new Map<string, D2File>();
  private readonly md = new Map<string, MdFile>();
  private cache: Derived | undefined;

  /** Tells whether the file, given by a path relative to the root, belongs to the index. */
  static accepts(path: string): boolean {
    return MODEL_FILE.test(path);
  }

  setFile(path: string, text: string): void {
    if (!Model.accepts(path) || this.texts.get(path) === text) return;
    this.invalidate(path);
    this.texts.set(path, text);
  }

  removeFile(path: string): void {
    if (this.texts.delete(path)) this.invalidate(path);
  }

  private invalidate(path: string): void {
    this.d2.delete(path);
    this.md.delete(path);
    if (path.endsWith('.d2')) this.cache = undefined;
  }

  has(path: string): boolean {
    return this.texts.has(path);
  }

  text(path: string): string | undefined {
    return this.texts.get(path);
  }

  paths(): string[] {
    return [...this.texts.keys()].sort();
  }

  d2File(path: string): D2File | undefined {
    return this.parsed(this.d2, path, parseD2);
  }

  markdown(path: string): MdFile | undefined {
    return this.parsed(this.md, path, parseMarkdown);
  }

  get relations(): readonly Relation[] {
    return this.derived().relations;
  }

  get diagrams(): readonly Diagram[] {
    return this.derived().diagrams;
  }

  /** All schemas sorted by name, including those that have only empty directories with `.gitkeep`. */
  get schemas(): Schema[] {
    const schemas = new Map<string, Schema>();
    for (const path of this.texts.keys()) {
      const [, database, schema] = IN_SCHEMA.exec(path) ?? [];
      if (database && schema) schemas.set(`${database}/${schema}`, { database, schema });
    }
    return [...schemas].sort(([a], [b]) => a.localeCompare(b)).map(([, schema]) => schema);
  }

  relationAt(path: string): Relation | undefined {
    return this.relations.find(relation => relation.path === path);
  }

  /** Finds tables by name: the same schema first, then the same database, then the whole model. */
  resolve(name: string, from: Schema): Relation[] {
    return resolveIn(this.derived().byName, name, from);
  }

  outgoing(relation: Relation): readonly Reference[] {
    return this.derived().outgoing.get(relation) ?? [];
  }

  /** Edges leading to the table from anywhere in the model, including from itself. */
  incoming(relation: Relation): readonly Reference[] {
    return this.derived().incoming.get(relation) ?? [];
  }

  diagramsOf(relation: Relation): readonly Diagram[] {
    return this.derived().diagramsOf.get(relation) ?? [];
  }

  private parsed<T>(cache: Map<string, T>, path: string, parse: (text: string) => T): T | undefined {
    const text = this.texts.get(path);
    if (text === undefined) return undefined;
    let result = cache.get(path);
    if (!result) cache.set(path, result = parse(text));
    return result;
  }

  private derived(): Derived {
    return this.cache ??= this.derive();
  }

  private derive(): Derived {
    const relations: Relation[] = [];
    const diagrams: Diagram[] = [];
    const byPath = new Map<string, Relation>();
    const byName = new Map<string, Relation[]>();

    for (const path of this.paths()) {
      const match = D2_OBJECT.exec(path);
      if (!match) continue;
      const [, database = '', schema = '', directory, name = ''] = match;
      const file = this.d2File(path)!;
      if (directory === 'diagrams') {
        diagrams.push({ database, schema, name, path, file });
        continue;
      }
      const kind = directory === 'views' ? 'view' : 'table';
      const table = file.tables.find(t => t.name.text === name) ?? file.tables[0];
      const relation: Relation = { kind, database, schema, name, path, file, table };
      relations.push(relation);
      byPath.set(path, relation);
      append(byName, name, relation);
    }

    const outgoing = new Map<Relation, Reference[]>();
    const incoming = new Map<Relation, Reference[]>();
    for (const source of relations) {
      for (const edge of source.file.edges) {
        const reference = { source, edge, targets: resolveIn(byName, edge.target.text, source) };
        append(outgoing, source, reference);
        for (const target of reference.targets) append(incoming, target, reference);
      }
    }

    const diagramsOf = new Map<Relation, Diagram[]>();
    for (const diagram of diagrams) {
      const shown = new Set(diagram.file.imports.map(item => byPath.get(importPath(diagram.path, item))));
      for (const relation of shown) if (relation) append(diagramsOf, relation, diagram);
    }
    return { relations, diagrams, byName, outgoing, incoming, diagramsOf };
  }
}

/** Path of the imported file, relative to the model root. */
export function importPath(from: string, { path }: Import): string {
  return resolvePath(from, path.text.replace(/\.d2$/, '') + '.d2');
}

/** Resolves a path written in the file `from`. */
export function resolvePath(from: string, target: string): string {
  return posix.join(posix.dirname(from), target);
}

/** A logical edge has no foreign key in the database. */
export function isLogical(edge: Edge): boolean {
  return edge.class?.text === 'logical_fk' || edge.class?.text === 'logical_fk_one';
}

function resolveIn(byName: Map<string, Relation[]>, name: string, from: Schema): Relation[] {
  const all = byName.get(name) ?? [];
  const inDatabase = all.filter(r => r.database === from.database);
  const inSchema = inDatabase.filter(r => r.schema === from.schema);
  return [inSchema, inDatabase, all].find(matches => matches.length > 0) ?? [];
}

function append<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}
