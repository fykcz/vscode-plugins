/** Syntax tree of the D2 subset described in SPEC.md, chapter 4. */

/** Part of a single line. All numbers are zero-based, `end` is exclusive. */
export interface Span {
  line: number;
  start: number;
  end: number;
}

/** Text without surrounding quotes, together with its position. */
export interface Token {
  text: string;
  span: Span;
}

export interface Problem {
  code: 'M003';
  message: string;
  span: Span;
}

export interface Import {
  /** Path as written, relative to the file and without the `.d2` extension. */
  path: Token;
}

export interface Constraint extends Token {
  /** Text before the first colon, or the whole text when there is none. */
  key: string;
  /** Text after the first colon. */
  value?: string;
}

export interface ForeignKey {
  span: Span;
  /** Missing when `foreign_key` is not followed by `table.column`. */
  target?: { table: Token; column: Token };
  /** Written as `foreign_key: table.column`; the correct separator is a semicolon. */
  isMisspelled?: boolean;
}

export type RowKind = 'column' | 'index' | 'hypertable';

/** One line of a table: a column, an index or the TimescaleDB setting. */
export interface Row {
  kind: RowKind;
  name: Token;
  type: Token;
  constraints: Constraint[];
  nullability?: 'null' | 'not null';
  primaryKey: boolean;
  unique: boolean;
  foreignKey?: ForeignKey;
  description?: Token;
}

export interface Table {
  name: Token;
  description?: Token;
  shape?: Token;
  class?: Token;
  rows: Row[];
  startLine: number;
  endLine: number;
}

export interface ColumnPair {
  source: Token;
  target: Token;
}

export interface Edge {
  source: Token;
  target: Token;
  /** Label as written, without quotes. */
  label?: Token;
  /** Empty when the label is missing or could not be read. */
  columns: ColumnPair[];
  /** Catalog name, `deferrable …` or `ON DELETE …`. */
  note?: string;
  /** Missing when the edge defines its own arrowheads. */
  class?: Token;
  startLine: number;
  endLine: number;
}

export interface D2File {
  imports: Import[];
  tables: Table[];
  edges: Edge[];
  problems: Problem[];
}
