import type { Dirent } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { Model } from './model';

const IGNORED = new Set(['node_modules', '.git', 'dist']);

/** Finds model roots in the directory, including the directory itself. */
export async function findRoots(directory: string): Promise<string[]> {
  if (await isRoot(directory)) return [directory];
  const roots = await Promise.all((await subdirectories(directory)).map(name => findRoots(join(directory, name))));
  return roots.flat().sort();
}

/** A root contains `common/header.d2` and at least one `<database>/<schema>/tables`. */
export async function isRoot(directory: string): Promise<boolean> {
  if (!await stat(join(directory, 'common', 'header.d2')).then(s => s.isFile(), () => false)) return false;
  for (const database of await subdirectories(directory)) {
    for (const schema of await subdirectories(join(directory, database))) {
      if ((await subdirectories(join(directory, database, schema))).includes('tables')) return true;
    }
  }
  return false;
}

export async function loadModel(root: string): Promise<Model> {
  const model = new Model();
  const load = async (directory: string): Promise<void> => {
    await Promise.all((await readdir(directory, { withFileTypes: true })).map(async entry => {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        if (!IGNORED.has(entry.name)) await load(path);
        return;
      }
      const name = relative(root, path).replaceAll('\\', '/');
      if (Model.accepts(name)) model.setFile(name, await readFile(path, 'utf8'));
    }));
  };
  await load(root);
  return model;
}

async function subdirectories(directory: string): Promise<string[]> {
  // An unreadable directory cannot contain a model we could work with.
  const entries = await readdir(directory, { withFileTypes: true }).catch((): Dirent[] => []);
  return entries.filter(e => e.isDirectory() && !IGNORED.has(e.name)).map(e => e.name);
}
