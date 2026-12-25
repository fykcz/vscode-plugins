#!/usr/bin/env node
import { run } from './run';

run(process.argv.slice(2), {
  out: text => process.stdout.write(text + '\n'),
  error: text => process.stderr.write(text + '\n'),
}).then(code => { process.exitCode = code; });
