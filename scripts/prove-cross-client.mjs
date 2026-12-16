import './portable-context.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const compose = (...args) => execFileSync('docker', ['compose', '-f', process.env.COMPOSE_FILE, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], timeout: 180_000 });
let shared = {};
const run = (service, command) => {
  const output = compose('run', '--rm', '--no-deps', '-e', `INTEROP_CASE=${JSON.stringify(shared)}`, service, ...command);
  const result = JSON.parse(output.trim().split('\n').at(-1));
  console.log(JSON.stringify(result));
  return result;
};
shared = run('sdk-client', ['node', '/client/scripts/prove-js-interop.mjs', 'prepare']);
shared = run('python-client', ['python', '/client/scripts/prove-python-interop.py', 'continue']);
assert.ok(shared.pythonTaskId && shared.jsTaskId);
fs.writeFileSync('evidence/shared-case.json', JSON.stringify(shared, null, 2) + '\n');
run('sdk-client', ['node', '/client/scripts/prove-js-interop.mjs', 'finish']);
run('python-client', ['python', '/client/scripts/prove-python-interop.py', 'verify']);
compose('restart', 'gateway');
compose('exec', '-T', 'gateway', 'node', '/lab-scripts/wait-ready.mjs', '--recover-lab-crash-loop');
run('sdk-client', ['node', '/client/scripts/prove-js-interop.mjs', 'verify']);
run('python-client', ['python', '/client/scripts/prove-python-interop.py', 'verify']);
console.log(JSON.stringify({ crossLanguageInteroperability: true, restart: true, newModelCalls: 2 }));
