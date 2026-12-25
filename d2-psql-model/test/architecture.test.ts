import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

test('src/core does not import vscode', () => {
  const core = join(import.meta.dirname, '..', 'src', 'core');
  const files = readdirSync(core, { recursive: true, encoding: 'utf8' }).filter(file => file.endsWith('.ts'));
  expect(files.length).toBeGreaterThan(0);
  for (const file of files) {
    expect(readFileSync(join(core, file), 'utf8'), file).not.toMatch(/['"]vscode['"]/);
  }
});
