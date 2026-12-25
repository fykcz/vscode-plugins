import { build } from 'esbuild';

const production = process.argv.includes('--production');

/** @type {import('esbuild').BuildOptions} */
const common = { bundle: true, platform: 'node', external: ['vscode'], logLevel: 'warning' };

await build({
  ...common,
  entryPoints: { extension: 'src/extension/extension.ts', cli: 'src/cli/cli.ts' },
  outdir: 'dist',
  target: 'node20',
  format: 'cjs',
  minify: production,
  sourcemap: !production,
});

if (process.argv.includes('--tests')) {
  await build({ ...common, entryPoints: { suite: 'test/integration/suite.ts' }, outdir: 'out', format: 'cjs' });
  await build({
    ...common,
    entryPoints: { runner: 'test/integration/runner.ts' },
    outdir: 'out',
    outExtension: { '.js': '.mjs' },
    format: 'esm',
    packages: 'external',
  });
}
