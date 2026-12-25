# D2 PostgreSQL Model

VS Code extension for PostgreSQL data models written in [D2](https://d2lang.com/) and documented in Markdown. The full specification (in Czech) is in [SPEC.md](./SPEC.md).

## Development

```
npm install
npm test
npm run typecheck
npm run build
npm run package
```

- `src/core` – parser, model index and checks; must not import `vscode`.
- `src/extension` – VS Code integration.
- `test/fixtures/model` – made-up model used by the tests.
