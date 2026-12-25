# D2 PostgreSQL Model

VS Code extension for PostgreSQL data models written in [D2](https://d2lang.com/) and documented in Markdown. The full specification (in Czech) is in [SPEC.md](./SPEC.md).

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
npm run typecheck
npm run build
npm run package
```

- `src/core` – parser, model index and checks; must not import `vscode`.
- `src/cli` – command line, `check` for CI.
- `src/extension` – VS Code integration.
- `test/fixtures/model` – made-up model used by the tests.
