# D2 PostgreSQL Model

VS Code extension for PostgreSQL data models written in [D2](https://d2lang.com/) and documented in Markdown. The full specification (in Czech) is in [SPEC.md](./SPEC.md).

## Features

- **Go to Definition** from diagram imports, edge targets, edge columns and `table.column` in constraints.
- **Find All References** to a table: edges, constraints and diagram imports.
- **Hover** over tables and columns, **CodeLens** above a table, **Outline** of a table.
- **D2 Model** view in the side bar: databases, schemas, tables, views, diagrams and edges in both directions. It follows the active editor and can be filtered by name.
- **Completion** of tables and columns in edges, foreign keys and indexes, of constraints, classes and types. Foreign keys without an edge are offered first.
- **New table and view** from the context menu of a schema or from the command palette. Creates the D2 file and its documentation and adds them to the schema README.
- **New database and schema** with the + button of the tree, from the context menu of a database or from the command palette. Creates the directories, the schema README and a row in the common README. Without a model in the workspace it creates a new one.
- **Rename** a database from the context menu of the tree. Changes links, imports and documentation of the model after a preview, then searches for the old name outside the model.
- **Rename** a table or view with F2 or from the context menu of the tree. Changes files, references, indexes, seeds, JSON schemas and links after a preview, then lists the documentation files where the old name remains in backticks.
- **Documentation follows D2**: saving a table or view updates sections "Sloupce" and "Vztahy" of its documentation. Descriptions written only in the documentation are kept. Can be turned off by `d2PsqlModel.updateDocumentationOnSave`.
- **Quick fix** for `M202` and `M203` updates section "Sloupce" of the documentation from the D2 file and keeps the existing descriptions.
- **Quick fixes** for `M104` (adds the edge of a foreign key), `M106` (semicolon after `foreign_key`) and `M204` (updates section "Vztahy").
- **Preview** of a diagram, or of a table with its neighbors. Click a table to show its neighborhood, double-click to open its D2 file. Needs the [`d2`](https://d2lang.com/) program; the pictures are drawn in a temporary directory, nothing is written to the model.
- Commands **D2 Model: Go to Table...**, **D2 Model: Go to Diagram...** and **D2 Model: Switch Between D2 and Documentation**.
- **Checks** `M001`–`M502` in the Problems panel, see [SPEC.md](./SPEC.md), chapter 5.3.

## Settings

- `d2PsqlModel.roots` – model root directories, absolute or relative to the workspace folder. Replaces the detection by `common/header.d2`.
- `d2PsqlModel.checks` – severity of individual checks, e.g. `{ "M502": "off", "M201": "warning" }`.
- `d2PsqlModel.d2Path` – path of the `d2` program for the preview, when it is not in `PATH`.

The command line ignores these settings and uses the default severities.

## Command line

```
npm run build
node dist/cli.js check <path> [--format text|json]
```

Checks every model found in the directory. Exit codes: `0` no errors (there may be warnings), `1` at least one error, `2` the check could not run (invalid arguments, no model found).

## Development

```
npm install
npm test
npm run test:integration
npm run typecheck
npm run build
npm run package
```

`test:integration` runs in a real VS Code. It downloads the oldest supported version, or uses the one in the `VSCODE_PATH` environment variable.

- `src/core` – parser, model index and checks; must not import `vscode`.
- `src/cli` – command line, `check` for CI.
- `src/extension` – VS Code integration.
- `test/fixtures/model` – made-up model used by the tests.

## License

[PolyForm Perimeter 1.0.0](./LICENSE). You may use the extension for any purpose, including commercial work, but you may not provide others with a product that competes with it. The license text is authoritative.
