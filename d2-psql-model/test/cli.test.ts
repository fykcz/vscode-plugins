import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { run } from '../src/cli/run';
import { MODEL_ROOT } from './fixtures';

let directory: string;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'd2-psql-model-'));
  cpSync(MODEL_ROOT, join(directory, 'model'), { recursive: true });
});
afterEach(() => rmSync(directory, { recursive: true }));

async function cli(...args: string[]) {
  const out: string[] = [];
  const errors: string[] = [];
  const code = await run(args, { out: text => out.push(text), error: text => errors.push(text) });
  return { code, out: out.join('\n'), errors: errors.join('\n') };
}

const write = (path: string, text: string) => writeFileSync(join(directory, 'model', path), text);

test('model without findings', async () => {
  expect(await cli('check', directory)).toEqual({ code: 0, out: '0 errors, 0 warnings, 0 information', errors: '' });
});

test('an error sets the exit code', async () => {
  write('ShopDB/public/diagrams/Stock.d2', '...@../tables/missing\n...@../../../common/placeholders\n');
  const { code, out } = await cli('check', directory);
  expect(code).toBe(1);
  expect(out).toMatch(/model\/ShopDB\/public\/diagrams\/Stock\.d2:1:5: error M002: /);
});

test('warnings do not set the exit code', async () => {
  write('ShopDB/public/seeds/customer_status.json', '{}');
  const { code, out } = await cli('check', directory, '--format', 'json');
  expect(code).toBe(0);
  expect(JSON.parse(out)).toMatchObject({
    findings: [{ code: 'M402', severity: 'warning', line: 1, column: 1 }],
    summary: { errors: 0, warnings: 1, information: 0 },
  });
});

test.each([[[]], [['check']], [['check', '.', '--format', 'xml']], [['check', '.', '--unknown']], [['check', 'does-not-exist']]])(
  'invalid arguments %j', async args => {
    const { code, errors } = await cli(...args);
    expect(code).toBe(2);
    expect(errors).not.toBe('');
  });

test('directory without a model', async () => {
  expect((await cli('check', join(directory, 'model', 'common'))).code).toBe(2);
});
