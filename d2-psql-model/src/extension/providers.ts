import * as vscode from 'vscode';
import { completionsAt, type CompletionKind } from '../core/completion';
import type { Row, Table } from '../core/d2';
import type { Model, Relation } from '../core/model';
import {
  definitionAt, descriptionToMarkdown, incomingLocations, referencesTo, relatedFiles, relationLocation, symbolAt,
} from '../core/navigation';
import { OPEN_FILES } from './commands';
import { toLocation, toRange, toUri } from './convert';
import type { ModelStore } from './modelStore';

// By path, not by language, so that it works without the extension that registers D2.
const D2_FILES: vscode.DocumentSelector = { scheme: 'file', pattern: '**/*.d2' };

export function registerProviders(store: ModelStore): vscode.Disposable {
  return vscode.Disposable.from(
    vscode.languages.registerDefinitionProvider(D2_FILES, {
      provideDefinition: (document, position) => provideDefinition(store, document, position),
    }),
    vscode.languages.registerReferenceProvider(D2_FILES, {
      provideReferences: (document, position, context) => provideReferences(store, document, position, context),
    }),
    vscode.languages.registerHoverProvider(D2_FILES, {
      provideHover: (document, position) => provideHover(store, document, position),
    }),
    vscode.languages.registerCompletionItemProvider(D2_FILES, {
      provideCompletionItems: (document, position) => provideCompletions(store, document, position),
    }, ' ', '.', '(', '['),
    vscode.languages.registerCodeLensProvider(D2_FILES, {
      onDidChangeCodeLenses: store.onDidChange,
      provideCodeLenses: document => provideCodeLenses(store, document),
    }),
    vscode.languages.registerDocumentSymbolProvider(D2_FILES, {
      provideDocumentSymbols: document => provideDocumentSymbols(store, document),
    }, { label: 'D2 PostgreSQL Model' }),
  );
}

function provideDefinition(
  store: ModelStore, document: vscode.TextDocument, position: vscode.Position,
): vscode.LocationLink[] | undefined {
  const file = store.locate(document.uri);
  const definition = file && definitionAt(file.model, file.path, position);
  return definition?.targets.map(({ path, span }) => ({
    originSelectionRange: toRange(definition.origin),
    targetUri: toUri(file!.root, path),
    targetRange: toRange(span),
  }));
}

function provideReferences(
  store: ModelStore, document: vscode.TextDocument, position: vscode.Position, context: vscode.ReferenceContext,
): vscode.Location[] | undefined {
  const file = store.locate(document.uri);
  const symbol = file && symbolAt(file.model, file.path, position);
  if (symbol?.kind !== 'relation') return undefined;
  return symbol.relations
    .flatMap(relation => [
      ...(context.includeDeclaration ? [relationLocation(relation)] : []),
      ...referencesTo(file!.model, relation),
    ])
    .map(location => toLocation(file!.root, location));
}

function provideHover(
  store: ModelStore, document: vscode.TextDocument, position: vscode.Position,
): vscode.Hover | undefined {
  const file = store.locate(document.uri);
  const symbol = file && symbolAt(file.model, file.path, position);
  if (!symbol) return undefined;
  const contents = symbol.kind === 'relation'
    ? symbol.relations.map(relation => relationHover(file!.root, file!.model, relation))
    : symbol.rows.map(({ relation, row }) => rowHover(relation, row));
  return new vscode.Hover(contents, toRange(symbol.span));
}

function relationHover(root: vscode.Uri, model: Model, relation: Relation): vscode.MarkdownString {
  const { table, kind, database, schema, name, path } = relation;
  const link = (label: string, target: string) => `[${label}](${toUri(root, target).toString()})`;
  const { documentation } = relatedFiles(model, relation);
  const diagrams = model.diagramsOf(relation).map(diagram => link(diagram.name, diagram.path));
  const primaryKey = table?.rows.filter(row => row.primaryKey).map(row => `\`${row.name.text}\``) ?? [];

  return markdown(
    `**${name}** – ${table?.class?.text ?? kind} in \`${database}/${schema}\``,
    table?.description && descriptionToMarkdown(table.description.text),
    primaryKey.length > 0 && `Primary key: ${primaryKey.join(', ')}`,
    [link('D2', path), ...(documentation ? [link('Documentation', documentation)] : [])].join(' · '),
    diagrams.length > 0 && `Diagrams: ${diagrams.join(', ')}`,
  );
}

function rowHover(relation: Relation, { name, type, constraints, description }: Row): vscode.MarkdownString {
  return markdown(
    `**${relation.name}.${name.text}** – \`${type.text}\``,
    constraints.length > 0 && constraints.map(constraint => `\`${constraint.text}\``).join('; '),
    description && descriptionToMarkdown(description.text),
  );
}

function markdown(...paragraphs: (string | false | undefined)[]): vscode.MarkdownString {
  return new vscode.MarkdownString(paragraphs.filter(Boolean).join('\n\n'));
}

const COMPLETION_KINDS: Record<CompletionKind, vscode.CompletionItemKind> = {
  table: vscode.CompletionItemKind.Struct,
  column: vscode.CompletionItemKind.Field,
  edge: vscode.CompletionItemKind.Reference,
  class: vscode.CompletionItemKind.EnumMember,
  type: vscode.CompletionItemKind.TypeParameter,
  keyword: vscode.CompletionItemKind.Keyword,
};

function provideCompletions(
  store: ModelStore, document: vscode.TextDocument, position: vscode.Position,
): vscode.CompletionItem[] | undefined {
  const file = store.locate(document.uri);
  const completions = file && completionsAt(file.model, file.path, position);
  if (!completions) return undefined;
  const inserting = new vscode.Range(position.line, completions.start, position.line, position.character);
  const replacing = inserting.with({ end: position.with({ character: completions.end }) });
  return completions.items.map(({ label, kind, detail, description }, i) => {
    const item = new vscode.CompletionItem({ label, description: detail }, COMPLETION_KINDS[kind]);
    item.range = { inserting, replacing };
    item.documentation = description && new vscode.MarkdownString(descriptionToMarkdown(description));
    // Keeps the order of items, VS Code would sort them alphabetically.
    item.sortText = String(i).padStart(5, '0');
    return item;
  });
}

function provideCodeLenses(store: ModelStore, document: vscode.TextDocument): vscode.CodeLens[] {
  const file = store.locate(document.uri);
  const relation = file?.model.relationAt(file.path);
  if (!relation?.table) return [];
  const { root, model } = file!;
  const range = toRange(relation.table.name.span);
  const { documentation, seed, jsonSchemas } = relatedFiles(model, relation);
  const diagrams = model.diagramsOf(relation).map(diagram => diagram.path);
  const incoming = incomingLocations(model, relation).map(location => toLocation(root, location));

  const lenses: vscode.CodeLens[] = [];
  const add = (title: string, command: string, ...args: unknown[]) =>
    lenses.push(new vscode.CodeLens(range, { title, command, arguments: args }));
  const addFiles = (title: string, paths: string[]) => {
    if (paths.length > 0) add(title, OPEN_FILES, paths.map(path => toUri(root, path)), `${title} – ${relation.name}`);
  };

  addFiles('Documentation', documentation ? [documentation] : []);
  addFiles(`Diagrams (${diagrams.length})`, diagrams);
  if (incoming.length > 0) {
    add(`Referenced by (${incoming.length})`, 'editor.action.showReferences', document.uri, range.start, incoming);
  }
  addFiles('Seed', seed ? [seed] : []);
  addFiles('JSON schemas', jsonSchemas);
  return lenses;
}

function provideDocumentSymbols(store: ModelStore, document: vscode.TextDocument): vscode.DocumentSymbol[] {
  const file = store.locate(document.uri);
  const relation = file?.model.relationAt(file.path);
  if (!relation) return [];

  const lines = (start: number, end: number) => new vscode.Range(start, 0, end, document.lineAt(end).text.length);
  const tables = relation.file.tables.map((table: Table) => {
    const symbol = new vscode.DocumentSymbol(
      table.name.text, table.class?.text ?? '', vscode.SymbolKind.Struct,
      lines(table.startLine, table.endLine), toRange(table.name.span));
    symbol.children = table.rows.map(row => new vscode.DocumentSymbol(
      row.name.text, row.type.text, rowSymbolKind(row),
      lines(row.name.span.line, row.name.span.line), toRange(row.name.span)));
    return symbol;
  });
  const edges = relation.file.edges.map(edge => new vscode.DocumentSymbol(
    `→ ${edge.target.text}`, edge.columns.map(column => column.source.text).join(', '), vscode.SymbolKind.Interface,
    lines(edge.startLine, edge.endLine), toRange(edge.target.span)));
  return [...tables, ...edges];
}

function rowSymbolKind(row: Row): vscode.SymbolKind {
  if (row.kind === 'index') return vscode.SymbolKind.Array;
  if (row.kind === 'hypertable') return vscode.SymbolKind.Property;
  return row.primaryKey ? vscode.SymbolKind.Key : vscode.SymbolKind.Field;
}
