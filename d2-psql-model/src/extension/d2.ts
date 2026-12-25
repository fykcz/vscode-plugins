import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { PreviewSource } from '../core/preview';

const TEMPORARY_PATH = /[^\s"]*d2-psql-model-\w{6}[\\/]/g;
const MAX_SVG_BYTES = 64 * 1024 * 1024;

/** Draws the source with the `d2` program in a temporary directory. The model itself is not touched. */
export async function renderSvg(d2Path: string, source: PreviewSource, signal: AbortSignal): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'd2-psql-model-'));
  try {
    for (const [path, text] of source.files) {
      const file = join(directory, path);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, text);
    }
    signal.throwIfAborted();
    // On Windows `../` imports work only with an absolute path written with forward slashes.
    const entry = join(directory, source.entry).replaceAll('\\', '/');
    return await run(d2Path, ['--no-xml-tag', entry, '-'], signal);
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
  }
}

function run(program: string, args: string[], signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const options = { signal, windowsHide: true, maxBuffer: MAX_SVG_BYTES, encoding: 'utf8' as const };
    execFile(program, args, options, (error, stdout, stderr) => {
      if (!error) resolve(stdout);
      else if (signal.aborted) reject(error);
      else if (error.code === 'ENOENT') {
        reject(new Error(`Program "${program}" was not found. Install D2 from https://d2lang.com, `
          + 'or set its path in the "d2PsqlModel.d2Path" setting.'));
      } else {
        // Paths in the temporary directory mean nothing to the user.
        reject(new Error(stderr.replace(TEMPORARY_PATH, '').trim() || error.message));
      }
    });
  });
}
