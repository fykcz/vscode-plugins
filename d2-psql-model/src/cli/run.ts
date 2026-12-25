import { stat } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { checkModel, type Finding, type Severity } from '../core/checks';
import { findRoots, loadModel } from '../core/loader';

const USAGE = 'Usage: d2-psql-model check <path> [--format text|json]';

export interface Output {
  out(text: string): void;
  error(text: string): void;
}

/** Returns the exit code: 0 no errors, 1 at least one error found, 2 the check could not run. */
export async function run(args: string[], output: Output): Promise<number> {
  const options = parse(args);
  if (typeof options === 'string') {
    output.error(`${options}\n${USAGE}`);
    return 2;
  }

  const directory = resolve(options.path);
  if (!await stat(directory).then(s => s.isDirectory(), () => false)) {
    output.error(`Directory "${options.path}" does not exist`);
    return 2;
  }
  const roots = await findRoots(directory);
  if (roots.length === 0) {
    output.error(`No model found in "${options.path}"`);
    return 2;
  }

  const findings: Finding[] = [];
  for (const root of roots) {
    for (const finding of checkModel(await loadModel(root))) {
      findings.push({ ...finding, path: (relative(process.cwd(), join(root, finding.path))).replaceAll('\\', '/') });
    }
  }

  const count = (severity: Severity) => findings.filter(f => f.severity === severity).length;
  const summary = { errors: count('error'), warnings: count('warning'), information: count('information') };
  if (options.format === 'json') {
    output.out(JSON.stringify({ findings: findings.map(toJson), summary }, null, 2));
  } else {
    for (const { path, span, severity, code, message } of findings) {
      output.out(`${path}:${span.line + 1}:${span.start + 1}: ${severity} ${code}: ${message}`);
    }
    output.out(`${summary.errors} errors, ${summary.warnings} warnings, ${summary.information} information`);
  }
  return summary.errors > 0 ? 1 : 0;
}

/** Lines and columns are one-based in the output; `endColumn` is exclusive. */
function toJson({ path, span, severity, code, message }: Finding) {
  return { path, line: span.line + 1, column: span.start + 1, endColumn: span.end + 1, severity, code, message };
}

function parse(args: string[]): { path: string; format: 'text' | 'json' } | string {
  try {
    const { values, positionals } = parseArgs({
      args,
      options: { format: { type: 'string', default: 'text' } },
      allowPositionals: true,
    });
    const [command, path, ...rest] = positionals;
    if (command !== 'check' || path === undefined || rest.length > 0) return 'Invalid arguments';
    if (values.format !== 'text' && values.format !== 'json') return `Unknown format "${values.format}"`;
    return { path, format: values.format };
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}
