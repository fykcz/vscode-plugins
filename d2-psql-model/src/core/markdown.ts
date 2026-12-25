import type { Span, Token } from './d2';

export interface MdLink {
  text: string;
  /** Link target as written, without the `#fragment`. */
  target: string;
  span: Span;
}

export interface MdRow {
  cells: Token[];
  span: Span;
}

export interface MdTable {
  header: MdRow;
  rows: MdRow[];
}

export interface MdSection {
  heading: Token;
  level: number;
  tables: MdTable[];
  /** Lines outside tables and code blocks. */
  text: Token[];
  /** Languages of fenced code blocks. */
  codeLanguages: string[];
}

export interface MdFile {
  /** Sections in document order; a section ends at the next heading of any level. */
  sections: MdSection[];
}

const HEADING = /^(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/;
const FENCE = /^\s*(`{3,}|~{3,})\s*([^\s`]*)/;
const LINK = /\[([^\]]*)\]\(\s*<?([^)\s>]+)>?[^)]*\)/g;

/** Reads the parts of a Markdown document that the checks need. */
export function parseMarkdown(text: string): MdFile {
  const sections: MdSection[] = [];
  let section: MdSection | undefined;
  let table: MdTable | undefined;
  let fence: string | undefined;

  text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/).forEach((line, number) => {
    const fenceMatch = FENCE.exec(line);
    if (fence !== undefined) {
      if (fenceMatch && fenceMatch[1]!.startsWith(fence) && fenceMatch[2] === '') fence = undefined;
      return;
    }
    if (fenceMatch) {
      fence = fenceMatch[1]!;
      table = undefined;
      section?.codeLanguages.push(fenceMatch[2]!.toLowerCase());
      return;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      const start = line.indexOf(heading[2]!, heading[1]!.length);
      section = {
        heading: { text: heading[2]!, span: { line: number, start, end: start + heading[2]!.length } },
        level: heading[1]!.length,
        tables: [],
        text: [],
        codeLanguages: [],
      };
      sections.push(section);
      table = undefined;
      return;
    }

    if (!section) return;
    if (/^\s*\|/.test(line)) {
      const row = parseRow(line, number);
      if (!table) section.tables.push(table = { header: row, rows: [] });
      else if (!row.cells.every(cell => /^:?-+:?$/.test(cell.text))) table.rows.push(row);
      return;
    }
    table = undefined;
    if (line.trim() !== '') section.text.push(trimmed(line, number, 0, line.length));
  });
  return { sections };
}

/** Finds a second-level section by its title. */
export function findSection(file: MdFile, title: string): MdSection | undefined {
  return file.sections.find(section => section.level === 2 && section.heading.text === title);
}

export function findLinks({ text, span }: Token): MdLink[] {
  return [...text.matchAll(LINK)].map(match => ({
    text: match[1]!,
    target: match[2]!.replace(/#.*$/, ''),
    span: { line: span.line, start: span.start + match.index, end: span.start + match.index + match[0].length },
  }));
}

/** Text of a table cell without Markdown formatting. */
export function plainText(cell: string): string {
  return cell
    .replace(LINK, '$1')
    .replace(/\\([\\|_*`])/g, '$1')
    .replace(/^(`+|\*\*|")(.*)\1$/, '$2')
    .trim();
}

function parseRow(line: string, number: number): MdRow {
  const cells: Token[] = [];
  let start = line.indexOf('|') + 1;
  for (let i = start; i <= line.length; i++) {
    if (line[i] === '\\') i++;
    else if (line[i] === '|') {
      cells.push(trimmed(line, number, start, i));
      start = i + 1;
    }
  }
  // The closing pipe is optional.
  if (line.slice(start).trim() !== '') cells.push(trimmed(line, number, start, line.length));
  const { span } = trimmed(line, number, 0, line.length);
  return { cells, span };
}

function trimmed(line: string, number: number, from: number, to: number): Token {
  const raw = line.slice(from, to);
  const text = raw.trim();
  const start = from + raw.length - raw.trimStart().length;
  return { text, span: { line: number, start, end: start + text.length } };
}
