import type {
  ColumnPair, Constraint, D2File, Edge, ForeignKey, Problem, Row, RowKind, Span, Table, Token,
} from './d2';

const NAME = String.raw`(?:"[^"]+"|[\p{L}\p{N}_]+)`;

const IMPORT = /^(\s*\.\.\.@)("[^"]+"|\S+)$/;
const TABLE_START = new RegExp(String.raw`^(\s*)(${NAME})\s*:\s*\{$`, 'u');
const EDGE_START = new RegExp(String.raw`^(\s*)(${NAME})(\s*<->\s*)(${NAME})(?:(\s*:\s*)(.*?))?(\s*\{)?$`, 'u');
const PROPERTY = new RegExp(String.raw`^(\s*)(${NAME})(\s*:\s*)(.+)$`, 'u');
const CONSTRAINT_BLOCK = /\{\s*constraint\s*:\s*\[/;
const FK_TARGET = new RegExp(String.raw`^(${NAME})\.(${NAME})$`, 'u');
const FK_MISSPELLED = new RegExp(String.raw`^(foreign_key\s*:\s*|foreign_key\s+)(${NAME})\.(${NAME})$`, 'u');
const LABEL_PAIR = new RegExp(String.raw`^(${NAME})(\s*=\s*)(${NAME})(?:\\n(.*))?$`, 'u');
const LABEL_COMPOSITE = /^\(([^()]+)\)(?:\s+(.+))?$/;
const ARROWHEAD = /^\s*(?:source|target)-arrowhead\s*:/;
const INDEX_NAME = /^(?:ux|ix|idx)_/;

/** Parses a table, view or diagram file. Never throws; unknown lines are reported as M003. */
export function parseD2(text: string): D2File {
  return new Parser(text).parse();
}

class Parser {
  private readonly lines: SourceLine[];
  private readonly file: D2File = { imports: [], tables: [], edges: [], problems: [] };
  private pos = 0;

  constructor(text: string) {
    this.lines = text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/).map(splitComment);
  }

  parse(): D2File {
    while (this.pos < this.lines.length) {
      const line = this.current();
      if (line.code === '') {
        this.pos++;
        continue;
      }
      const imported = IMPORT.exec(line.code);
      if (imported) {
        this.file.imports.push({ path: token(this.pos, imported[1]!.length, imported[2]!) });
        this.pos++;
      } else if (TABLE_START.test(line.code)) {
        this.parseTable();
      } else if (EDGE_START.test(line.code)) {
        this.parseEdge();
      } else {
        this.skipUnknown('Unrecognized line');
      }
    }
    return this.file;
  }

  private current(): SourceLine {
    return this.lines[this.pos]!;
  }

  private parseTable(): void {
    const line = this.current();
    const match = TABLE_START.exec(line.code)!;
    const table: Table = {
      name: token(this.pos, match[1]!.length, match[2]!),
      description: this.comment(),
      rows: [],
      startLine: this.pos,
      endLine: this.pos,
    };
    this.file.tables.push(table);
    this.pos++;

    while (this.pos < this.lines.length) {
      const { code } = this.current();
      if (code.trim() === '}') {
        table.endLine = this.pos++;
        return;
      }
      // An edge or another table means the closing brace is missing, typically while typing.
      if (EDGE_START.test(code) || /^\S/.test(code) && TABLE_START.test(code)) break;
      if (code !== '') {
        table.endLine = this.pos;
        this.parseTableLine(table);
      } else {
        this.pos++;
      }
    }
    this.report(`Missing closing brace of table "${table.name.text}"`, table.name.span);
  }

  private parseTableLine(table: Table): void {
    const { code } = this.current();
    const match = PROPERTY.exec(code);
    if (!match) return this.skipUnknown('Unrecognized line in a table');

    const name = token(this.pos, match[1]!.length, match[2]!);
    const valueStart = match[1]!.length + match[2]!.length + match[3]!.length;
    const value = match[4]!;

    if (match[2] === 'shape' || match[2] === 'class') {
      // A column may have the same name; it always has a constraint.
      if (!CONSTRAINT_BLOCK.test(value)) {
        table[match[2]] = token(this.pos, valueStart, value);
        this.pos++;
        return;
      }
    }

    const split = splitConstraints(value);
    if (!split) return this.skipUnknown('Unrecognized column definition');

    const constraints = split.items.map(item => this.constraint(item.text, valueStart + item.offset));
    const has = (text: string) => constraints.some(c => c.text === text);
    table.rows.push({
      kind: rowKind(name.text, split.type),
      name,
      type: token(this.pos, valueStart, split.type),
      constraints,
      nullability: has('not null') ? 'not null' : has('null') ? 'null' : undefined,
      primaryKey: has('primary_key'),
      unique: has('unique'),
      foreignKey: foreignKey(constraints),
      description: this.comment(),
    } satisfies Row);
    this.pos++;
  }

  private constraint(text: string, start: number): Constraint {
    const colon = text.indexOf(':');
    return {
      text,
      span: { line: this.pos, start, end: start + text.length },
      key: colon < 0 ? text : text.slice(0, colon).trim(),
      value: colon < 0 ? undefined : text.slice(colon + 1).trim(),
    };
  }

  private parseEdge(): void {
    const match = EDGE_START.exec(this.current().code)!;
    const [, indent = '', source = '', arrow = '', target = '', colon = '', label = '', brace] = match;
    const targetStart = indent.length + source.length + arrow.length;
    const edge: Edge = {
      source: token(this.pos, indent.length, source),
      target: token(this.pos, targetStart, target),
      columns: [],
      startLine: this.pos,
      endLine: this.pos,
    };
    this.file.edges.push(edge);

    if (label !== '') {
      edge.label = token(this.pos, targetStart + target.length + colon.length, label);
      Object.assign(edge, parseLabel(edge.label));
    }
    if (edge.columns.length === 0) {
      this.report('Unrecognized edge label', edge.label?.span ?? this.lineSpan());
    }
    this.pos++;
    if (brace) this.parseEdgeBody(edge);
  }

  private parseEdgeBody(edge: Edge): void {
    while (this.pos < this.lines.length) {
      const { code } = this.current();
      if (code.trim() === '}') {
        edge.endLine = this.pos++;
        return;
      }
      if (EDGE_START.test(code) || /^\S/.test(code) && TABLE_START.test(code)) break;
      if (code === '') {
        this.pos++;
        continue;
      }
      edge.endLine = this.pos;
      const property = PROPERTY.exec(code);
      if (property?.[2] === 'class') {
        const start = property[1]!.length + property[2].length + property[3]!.length;
        edge.class = token(this.pos, start, property[4]!);
        this.pos++;
      } else if (ARROWHEAD.test(code)) {
        this.skipBlock();
      } else {
        this.skipUnknown('Unrecognized line in an edge');
      }
    }
    this.report('Missing closing brace of an edge', edge.source.span);
  }

  /** Reports the current line and skips it, including the block it opens. */
  private skipUnknown(message: string): void {
    this.report(message, this.lineSpan());
    this.skipBlock();
  }

  /** Skips the current line and, when it opens a block, everything up to the closing brace. */
  private skipBlock(): void {
    const start = this.pos;
    let depth = 0;
    for (let i = start; i < this.lines.length; i++) {
      const { code } = this.lines[i]!;
      // An unclosed block must not swallow the rest of the file.
      if (i > start && EDGE_START.test(code)) break;
      depth += braceBalance(code);
      if (depth <= 0) {
        this.pos = i + 1;
        return;
      }
    }
    this.pos = start + 1;
  }

  private report(message: string, span: Span): void {
    this.file.problems.push({ code: 'M003', message, span } satisfies Problem);
  }

  private lineSpan(): Span {
    const { code } = this.current();
    return { line: this.pos, start: code.length - code.trimStart().length, end: code.length };
  }

  private comment(): Token | undefined {
    const { comment, commentStart } = this.current();
    if (!comment) return undefined;
    return { text: comment, span: { line: this.pos, start: commentStart, end: commentStart + comment.length } };
  }
}

interface SourceLine {
  /** Line without the comment and trailing whitespace. */
  code: string;
  /** Trimmed comment text without `#`. */
  comment: string;
  commentStart: number;
}

function splitComment(line: string): SourceLine {
  for (let i = 0; i < line.length; i++) {
    const quoteEnd = skipQuoted(line, i);
    if (quoteEnd > i) {
      i = quoteEnd;
    } else if (line[i] === '#' && (i === 0 || /\s/.test(line[i - 1]!))) {
      const raw = line.slice(i + 1);
      return {
        code: line.slice(0, i).trimEnd(),
        comment: raw.trim(),
        commentStart: i + 1 + raw.length - raw.trimStart().length,
      };
    }
  }
  return { code: line.trimEnd(), comment: '', commentStart: line.length };
}

/** Returns the index of the closing quote, or `i` when no quoted text starts there. */
function skipQuoted(text: string, i: number): number {
  const quote = text[i];
  if (quote !== '"' && quote !== "'") return i;
  const end = text.indexOf(quote, i + 1);
  return end < 0 ? i : end;
}

function braceBalance(code: string): number {
  let depth = 0;
  for (let i = 0; i < code.length; i++) {
    i = skipQuoted(code, i);
    if (code[i] === '{') depth++;
    else if (code[i] === '}') depth--;
  }
  return depth;
}

/** Splits `type {constraint: [a; b]}`. Returns undefined when the braces are malformed. */
function splitConstraints(value: string): { type: string; items: { text: string; offset: number }[] } | undefined {
  const open = CONSTRAINT_BLOCK.exec(value);
  if (!open) return /[{}]/.test(value) ? undefined : { type: value, items: [] };

  const type = value.slice(0, open.index).trimEnd();
  if (type === '') return undefined;

  const items: { text: string; offset: number }[] = [];
  let itemStart = open.index + open[0].length;
  const addItem = (end: number) => {
    const raw = value.slice(itemStart, end);
    const text = raw.trim();
    if (text !== '') items.push({ text, offset: itemStart + raw.length - raw.trimStart().length });
    itemStart = end + 1;
  };

  let depth = 0;
  for (let i = itemStart; i < value.length; i++) {
    i = skipQuoted(value, i);
    const char = value[i]!;
    if (char === ']' && depth === 0) {
      addItem(i);
      return /^\]\s*\}$/.test(value.slice(i)) ? { type, items } : undefined;
    }
    if ('([{'.includes(char)) depth++;
    else if (')]}'.includes(char)) depth--;
    else if (char === ';' && depth === 0) addItem(i);
  }
  return undefined;
}

function rowKind(name: string, type: string): RowKind {
  if (name === 'hypertable') return 'hypertable';
  return INDEX_NAME.test(name) || /^index\s*\(/.test(type) ? 'index' : 'column';
}

function foreignKey(constraints: Constraint[]): ForeignKey | undefined {
  const index = constraints.findIndex(c => c.text === 'foreign_key');
  if (index < 0) return misspelledForeignKey(constraints);
  const { span } = constraints[index]!;
  const next = constraints[index + 1];
  const match = next && FK_TARGET.exec(next.text);
  if (!match) return { span };
  const { line, start } = next.span;
  return {
    span,
    target: {
      table: token(line, start, match[1]!),
      column: token(line, start + match[1]!.length + 1, match[2]!),
    },
  };
}

/** A colon or a space instead of the semicolon. The target is known, so other findings make sense. */
function misspelledForeignKey(constraints: Constraint[]): ForeignKey | undefined {
  for (const { text, span } of constraints) {
    const match = FK_MISSPELLED.exec(text);
    if (!match) continue;
    const start = span.start + match[1]!.length;
    return {
      span,
      target: {
        table: token(span.line, start, match[2]!),
        column: token(span.line, start + match[2]!.length + 1, match[3]!),
      },
      isMisspelled: true,
    };
  }
  return undefined;
}

function parseLabel(label: Token): { columns: ColumnPair[]; note?: string } {
  const { line, start } = label.span;
  const pair = LABEL_PAIR.exec(label.text);
  if (pair) {
    const targetStart = start + pair[1]!.length + pair[2]!.length;
    return {
      columns: [{ source: token(line, start, pair[1]!), target: token(line, targetStart, pair[3]!) }],
      note: pair[4]?.trim() || undefined,
    };
  }

  const composite = LABEL_COMPOSITE.exec(label.text);
  if (!composite) return { columns: [] };
  const columns: ColumnPair[] = [];
  let offset = start + 1;
  for (const part of composite[1]!.split(',')) {
    const name = part.trim();
    if (name === '') return { columns: [] };
    const column = token(line, offset + part.length - part.trimStart().length, name);
    columns.push({ source: column, target: column });
    offset += part.length + 1;
  }
  return { columns, note: composite[2] };
}

/** Creates a token; surrounding double quotes are left out of both the text and the span. */
function token(line: number, start: number, raw: string): Token {
  const quoted = raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"');
  const text = quoted ? raw.slice(1, -1) : raw;
  const from = quoted ? start + 1 : start;
  return { text, span: { line, start: from, end: from + text.length } };
}
