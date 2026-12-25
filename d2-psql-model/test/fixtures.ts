import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const MODEL_ROOT = join(import.meta.dirname, 'fixtures', 'model');

/** Reads a fixture with LF line endings, whatever git checked out. */
export function readFixture(path: string): string {
  return readFileSync(join(MODEL_ROOT, path), 'utf8').replaceAll('\r\n', '\n');
}

/** Tables, views and diagrams of the made-up model, relative to its root. */
export function modelD2Files(): string[] {
  return readdirSync(MODEL_ROOT, { recursive: true, encoding: 'utf8' })
    .map(path => path.replaceAll('\\', '/'))
    .filter(path => /\/(tables|views|diagrams)\/[^/]+\.d2$/.test(path));
}
