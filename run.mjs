#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes, createHash } from 'node:crypto';
import { spawn } from 'node:child_process';

const root = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
if (args.includes('--help')) {
  console.log('Usage: node run.mjs [--reuse-build] [--cold] [--output DIRECTORY]\nDefault: build from pinned public inputs; use fresh volumes; clean up on success/failure.\n--reuse-build requires images with the exact input fingerprint. --cold disables build-layer reuse.');
  process.exit(0);
}
const options = { reuse: false, cold: false };
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--reuse-build') options.reuse = true;
  else if (args[i] === '--cold') options.cold = true;
  else if (args[i] === '--output' && args[i + 1]) options.output = path.resolve(args[++i]);
  else throw new Error(`Unknown or incomplete option: ${args[i]}`);
}
assert.ok(!(options.reuse && options.cold), '--reuse-build and --cold are mutually exclusive');
assert.ok(Number(process.versions.node.split('.')[0]) >= 24, 'Host harness requires Node.js 24+');
const inputs = JSON.parse(fs.readFileSync(path.join(root, 'inputs.json'), 'utf8'));
const project = `a2a-portable-${randomBytes(6).toString('hex')}`;
const output = options.output ?? path.join(root, 'runs', project);
assert.ok(!output.startsWith(root + path.sep) || output.startsWith(path.join(root, 'runs') + path.sep), 'Output inside the harness must be below runs/');
fs.mkdirSync(path.dirname(output), { recursive: true });
fs.mkdirSync(output);
fs.mkdirSync(path.join(output, 'evidence'));
const logs = path.join(output, 'logs'); fs.mkdirSync(logs);
const hash = data => createHash('sha256').update(data).digest('hex');
function tree(directory, prefix = '') {
  return fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)).flatMap(entry => {
    const relative = `${prefix}${entry.name}`;
    if (['.git', 'runs', 'node_modules'].includes(entry.name)) return [];
    if (entry.isSymbolicLink()) throw new Error(`Symlinks are not accepted as harness inputs: ${relative}`);
    return entry.isDirectory() ? tree(path.join(directory, entry.name), `${relative}/`) : [relative];
  });
}
const hashes = Object.fromEntries(tree(root).map(name => [name, hash(fs.readFileSync(path.join(root, name)))]));
const imageInputs = Object.fromEntries(Object.entries(hashes).filter(([name]) => name === 'Dockerfile' || name === '.dockerignore' || name === 'expected-runtime-sources.json' || name === 'inputs.json' || name.startsWith('scripts/') || name.startsWith('js-client/') || name === 'python-requirements.lock'));
const fingerprint = hash(JSON.stringify(imageInputs));
const targets = ['gateway', 'fixtures', 'sdk-client', 'python-client'];
const images = Object.fromEntries(targets.map(name => [name, `a2a-portable-${name}:${fingerprint.slice(0, 20)}`]));
const report = { schemaVersion: 1, status: 'running', project, startedAt: new Date().toISOString(), inputs, harness: { fingerprint, hashes }, build: { mode: options.reuse ? 'verified-existing-images' : options.cold ? 'cold-build' : 'build-with-cache', images }, stages: [], cleanup: { attempted: false } };
const save = () => fs.writeFileSync(path.join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
save();
let current;
let interrupted;
let stopping = false;
function stopChild(signal = 'SIGTERM', child = current) {
  if (!child?.pid) return;
  try { process.kill(process.platform === 'win32' ? child.pid : -child.pid, signal); } catch (error) { if (error.code !== 'ESRCH') throw error; }
}
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => {
  interrupted = signal; stopping = true; const child = current; stopChild('SIGTERM', child);
  const timer = setTimeout(() => stopChild('SIGKILL', child), 5000); timer.unref();
});
const env = { ...process.env, COMPOSE_FILE: path.join(output, 'compose.json'), COMPOSE_PROJECT_NAME: project, COMPOSE_DISABLE_ENV_FILE: '1', COMPOSE_ENV_FILES: path.join(output, 'empty.env') };
fs.writeFileSync(env.COMPOSE_ENV_FILES, '');
async function command(name, executable, argv, { timeout = 180_000, allowFailure = false, cleanup = false } = {}) {
  if (stopping && !cleanup) throw new Error(`Interrupted by ${interrupted}`);
  console.log(`[${name}] starting`);
  const stage = { name, startedAt: new Date().toISOString(), status: 'running', log: `logs/${String(report.stages.length + 1).padStart(3, '0')}-${name}.log` };
  report.stages.push(stage); save();
  const started = Date.now();
  const fd = fs.openSync(path.join(output, stage.log), 'w');
  const child = spawn(executable, argv, { cwd: output, env, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
  current = child;
  let stdout = ''; let spawnError; let timedOut = false;
  child.stdout.on('data', data => { fs.writeSync(fd, data); if (stdout.length < 8 * 1024 * 1024) stdout += data.toString(); });
  child.stderr.on('data', data => fs.writeSync(fd, data));
  child.on('error', error => { spawnError = error; });
  const timer = setTimeout(() => { timedOut = true; stopChild('SIGTERM', child); const kill = setTimeout(() => stopChild('SIGKILL', child), 5000); kill.unref(); }, timeout);
  const progress = setInterval(() => console.log(`[${name}] running (${Math.round((Date.now() - started) / 1000)}s)`), 30_000);
  const [code, signal] = await new Promise(resolve => child.on('close', (code, signal) => resolve([code, signal])));
  clearTimeout(timer); clearInterval(progress); fs.closeSync(fd); current = undefined;
  Object.assign(stage, { elapsedMs: Date.now() - started, exitCode: code, signal, status: code === 0 && !spawnError && !timedOut ? 'passed' : 'failed' });
  if (timedOut) stage.error = 'Command timed out';
  if (spawnError) stage.error = spawnError.message;
  save(); console.log(`[${name}] ${stage.status}`);
  if (stage.status !== 'passed' && !allowFailure) throw new Error(`${name} failed; see ${stage.log}${stage.error ? ': ' + stage.error : ''}`);
  return { code, stdout, stage };
}
const docker = (name, argv, opts) => command(name, 'docker', argv, opts);
const compose = (name, argv, opts) => docker(name, ['compose', '-f', env.COMPOSE_FILE, '--project-name', project, '--env-file', env.COMPOSE_ENV_FILES, ...argv], opts);
const proof = (name, script, ...argv) => command(name, process.execPath, [path.join(root, 'scripts', script), ...argv], { timeout: 600_000 });
const ready = name => compose(name, ['exec', '-T', 'gateway', 'node', '/lab-scripts/wait-ready.mjs', '--recover-lab-crash-loop']);
function makeCompose() {
  const isolated = { user: 'node', init: true, read_only: true, cap_drop: ['ALL'], security_opt: ['no-new-privileges:true'], networks: ['lab'], labels: { 'io.openclaw.a2a.portable.run': project } };
  const fixture = (script, memory = '128m') => ({ ...isolated, image: images.fixtures, command: ['node', `/lab-scripts/${script}`], mem_limit: memory });
  return {
    name: project,
    services: {
      model: { ...fixture('model-fixture.mjs', '256m'), tmpfs: ['/tmp'] },
      remote: { ...fixture('remote-fixture.mjs'), environment: { A2A_RAW_FILES_LAB: '1' } },
      ingress: { ...fixture('ingress.mjs'), networks: ['frontend', 'lab'], ports: [{ target: 8080, published: '0', host_ip: '127.0.0.1' }] },
      gateway: { ...isolated, image: images.gateway, mem_limit: '4g', stop_grace_period: '30s', tmpfs: ['/tmp', '/home/node/.cache:uid=1000,gid=1000'], volumes: ['state:/lab'], environment: { OPENCLAW_SKIP_CRON: '1', OPENCLAW_STATE_DIR: '/lab/state', OPENCLAW_CONFIG_PATH: '/lab/state/openclaw.json', OPENCLAW_GATEWAY_TOKEN: 'a2a-lab-synthetic-gateway-token', NODE_OPTIONS: '--max-old-space-size=3072' } },
      'sdk-client': { ...isolated, image: images['sdk-client'], profiles: ['verify'], mem_limit: '512m' },
      'python-client': { ...isolated, image: images['python-client'], user: '1000:1000', profiles: ['verify'], mem_limit: '256m' },
    },
    networks: { frontend: { labels: { 'io.openclaw.a2a.portable.run': project } }, lab: { internal: true, labels: { 'io.openclaw.a2a.portable.run': project } } },
    volumes: { state: { labels: { 'io.openclaw.a2a.portable.run': project } } },
  };
}
fs.writeFileSync(env.COMPOSE_FILE, JSON.stringify(makeCompose(), null, 2));
async function ownership(kind) {
  const args = kind === 'container' ? ['ps', '-aq'] : [kind, 'ls', '-q'];
  const found = await docker(`cleanup-list-${kind}`, [...args, '--filter', `label=com.docker.compose.project=${project}`], { cleanup: true });
  const ids = found.stdout.trim().split(/\s+/).filter(Boolean);
  if (ids.length) {
    const result = await docker(`cleanup-inspect-${kind}`, [...(kind === 'container' ? [] : [kind]), 'inspect', ...ids], { cleanup: true });
    for (const resource of JSON.parse(result.stdout)) {
      const labels = resource.Config?.Labels ?? resource.Labels;
      assert.equal(labels?.['io.openclaw.a2a.portable.run'], project, 'Cleanup refused: resource ownership does not match');
    }
  }
  return ids;
}
try {
  const disk = fs.statfsSync(output);
  const availableBytes = disk.bavail * disk.bsize;
  const requiredBytes = (options.reuse ? 2 : 24) * 1024 ** 3;
  report.diskPreflight = { availableBytes, requiredBytes, filesystem: output };
  save();
  assert.ok(availableBytes >= requiredBytes, `Insufficient host disk space: ${(availableBytes / 1024 ** 3).toFixed(1)} GiB available; ${requiredBytes / 1024 ** 3} GiB required before ${options.reuse ? 'runtime proofs' : 'building'}. Free space without deleting other labs, then retry with a new output directory.`);
  if (fs.existsSync(path.join(root, '.git'))) {
    const commit = (await command('harness-commit', 'git', ['-C', root, 'rev-parse', 'HEAD'])).stdout.trim();
    const status = (await command('harness-status', 'git', ['-C', root, 'status', '--porcelain', '--untracked-files=all'])).stdout;
    report.harness.git = { commit, clean: status.trim() === '' };
  }
  const info = JSON.parse((await docker('docker-info', ['info', '--format', '{{json .}}'])).stdout);
  report.host = { node: process.version, os: process.platform, dockerOS: info.OSType, dockerArch: info.Architecture, dockerMemory: info.MemTotal, cpus: info.NCPU };
  assert.equal(info.OSType, 'linux', 'Linux containers are required');
  assert.ok(['aarch64', 'arm64'].includes(info.Architecture), 'This pinned Python lock is qualified for Linux/ARM64 only; emulated/AMD64 runs are not claimed');
  assert.ok(info.MemTotal >= 14 * 1024 ** 3, 'Allow at least 14 GiB Docker memory for the full build; do not stop unrelated containers');
  await docker('compose-version', ['compose', 'version']);
  for (const target of targets) {
    if (!options.reuse) {
      await docker(`build-${target}`, ['build', '--progress=plain', ...(options.cold ? ['--no-cache'] : []), '--platform', inputs.platform, '--target', target, '--tag', images[target], '--label', `io.openclaw.a2a.inputs=${fingerprint}`, '--label', `org.opencontainers.image.revision=${inputs.source.commit}`, '--build-arg', `NODE_IMAGE=${inputs.nodeImage}`, '--build-arg', `PYTHON_IMAGE=${inputs.pythonImage}`, '--build-arg', `SOURCE_URL=${inputs.source.url}`, '--build-arg', `SOURCE_SHA256=${inputs.source.sha256}`, '--build-arg', `SOURCE_COMMIT=${inputs.source.commit}`, root], { timeout: 3_600_000 });
    }
    const image = JSON.parse((await docker(`image-${target}`, ['image', 'inspect', images[target]])).stdout)[0];
    assert.equal(image.Config.Labels['io.openclaw.a2a.inputs'], fingerprint, 'Image fingerprint does not match');
    (report.build.imageIds ??= {})[target] = image.Id;
  }
  const verified = await docker('runtime-provenance', ['run', '--rm', '--network', 'none', '--memory', '256m', '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges:true', '--label', `com.docker.compose.project=${project}`, '--label', `io.openclaw.a2a.portable.run=${project}`, images.gateway, 'node', '-e', `
    const fs = require('node:fs'), crypto = require('node:crypto'), assert = require('node:assert/strict');
    const expected = JSON.parse(fs.readFileSync('/lab-expected-source.json'));
    for (const [file, digest] of Object.entries(expected.sha256)) assert.equal(crypto.createHash('sha256').update(fs.readFileSync('/app/' + file)).digest('hex'), digest, file);
    const build = JSON.parse(fs.readFileSync('/app/dist/build-info.json'));
    assert.equal(build.commit, expected.commit);
    const workerAssets = JSON.parse(fs.readFileSync('/lab-worker-assets.json'));
    assert.ok(workerAssets.length > 0);
    console.log(JSON.stringify({ commit: build.commit, runtimeSourceFiles: Object.keys(expected.sha256).length, sourceHashesMatch: true, workerAssets, node: process.version, platform: process.platform, arch: process.arch }));
  `]);
  report.runtimeProvenance = JSON.parse(verified.stdout);
  await compose('start-fixtures', ['up', '-d', '--no-deps', 'model', 'remote', 'ingress']);
  const address = (await compose('published-port', ['port', 'ingress', '8080'])).stdout.trim();
  assert.match(address, /^127\.0\.0\.1:[0-9]+$/);
  env.A2A_LAB_BASE = `http://${address}`; report.origin = env.A2A_LAB_BASE;
  await compose('initialize', ['run', '--rm', '--no-deps', '-e', `A2A_LAB_BASE=${env.A2A_LAB_BASE}`, 'gateway', 'node', '/lab-scripts/configure-portable.mjs', '--init']);
  await compose('native-config-migration', ['run', '--rm', '--no-deps', 'gateway', 'node', 'openclaw.mjs', '--profile', 'a2a-lab', 'doctor', '--fix', '--non-interactive']);
  await compose('start-disabled', ['up', '-d', '--no-deps', 'gateway']);
  await ready('ready-disabled');
  await proof('default-off', 'prove-raw-files.mjs', '--disabled');
  await compose('stop-for-enable', ['stop', 'gateway']);
  await compose('enable-raw', ['run', '--rm', '--no-deps', '-e', `A2A_LAB_BASE=${env.A2A_LAB_BASE}`, 'gateway', 'node', '/lab-scripts/configure-portable.mjs', '--enabled']);
  await compose('start-enabled', ['up', '-d', '--no-deps', 'gateway']);
  await ready('ready-enabled');
  await proof('raw-files', 'prove-raw-files.mjs');
  await compose('sdk-raw', ['run', '--rm', '--no-deps', 'sdk-client', 'node', '/client/scripts/prove-sdk-raw-files.mjs']);
  await compose('retention-prepare', ['exec', '-T', 'gateway', 'node', '/lab-scripts/prepare-raw-retention.mjs']);
  await compose('retention-restart', ['restart', 'gateway']); await ready('retention-ready');
  await proof('source-receipts', 'prove-source-receipts.mjs');
  await proof('outbound', 'prove-outbound.mjs');
  await proof('outbound-questions', 'prove-outbound-questions.mjs');
  await proof('questions', 'prove-questions.mjs');
  await proof('streaming', 'prove.mjs', '--host');
  await compose('streaming-restart', ['restart', 'gateway']); await ready('streaming-ready');
  await proof('streaming-replay', 'prove.mjs', '--host', 'after-restart');
  await compose('sdk-streaming', ['run', '--rm', '--no-deps', 'sdk-client', 'node', '/client/scripts/prove-sdk.mjs']);
  await proof('push', 'prove-push.mjs');
  await proof('listing', 'prove-raw-list-tasks.mjs');
  await proof('recovery', 'prove-recovery.mjs');
  await proof('cross-client', 'prove-cross-client.mjs');
  await compose('native-retention', ['exec', '-T', 'gateway', 'node', '/lab-scripts/verify-raw-retention.mjs'], { timeout: 240_000 });
  const final = JSON.parse((await compose('final-model-state', ['exec', '-T', 'model', 'node', '-e', "fetch('http://127.0.0.1:8080/stats').then(r=>r.text()).then(console.log)"])).stdout);
  assert.deepEqual(final.pending, []);
  report.pendingModelStreams = 0;
  assert.deepEqual(Object.fromEntries(tree(root).map(name => [name, hash(fs.readFileSync(path.join(root, name)))])), hashes, 'Harness inputs changed during this run');
  report.status = 'passed';
} catch (error) {
  report.status = interrupted ? 'interrupted' : 'failed'; report.error = error.message;
  console.error(error.message);
} finally {
  report.cleanup.attempted = true;
  try {
    for (const kind of ['container', 'volume', 'network']) await ownership(kind);
    if (report.status !== 'passed') {
      try {
        await compose('failure-state', ['ps', '--all', '--format', 'json'], { timeout: 15_000, allowFailure: true, cleanup: true });
        await compose('failure-services', ['logs', '--no-color', '--tail', '200'], { timeout: 15_000, allowFailure: true, cleanup: true });
      } catch (error) { report.diagnosticsError = error.message; }
    }
    await compose('cleanup', ['down', '--volumes', '--remove-orphans'], { timeout: 180_000, cleanup: true });
    const remaining = {};
    for (const kind of ['container', 'volume', 'network']) remaining[kind] = await ownership(kind);
    assert.ok(Object.values(remaining).every(ids => ids.length === 0), 'Owned resources remain after cleanup');
    report.cleanup.passed = true;
  } catch (error) {
    report.cleanup.passed = false; report.cleanup.error = error.message; report.status = 'failed';
  }
  report.finishedAt = new Date().toISOString();
  save();
  const lines = [`# A2A portable proof`, '', `Result: **${report.status}**`, '', `Source: \`${inputs.source.commit}\``, `Project: \`${project}\``, `Build: ${report.build.mode}`, `Cleanup: ${report.cleanup.passed ? 'verified' : 'FAILED; inspect report.json before manual cleanup'}`, '', ...(report.error ? [`Failure: ${report.error}`, ''] : []), '| Step | Result | Seconds |', '| --- | --- | ---: |', ...report.stages.map(s => `| [${s.name}](${s.log}) | ${s.status} | ${Math.round((s.elapsedMs ?? 0) / 1000)} |`), '', 'Synthetic fixtures only. Linux/ARM64; no LLM-quality, current-main, full-protocol or other-platform claim. Images/build cache remain available; containers, networks and the fresh state volume are removed.'];
  fs.writeFileSync(path.join(output, 'REPORT.md'), lines.join('\n') + '\n');
  console.log(`Report: ${path.join(output, 'REPORT.md')}`);
}
process.exitCode = report.status === 'passed' ? 0 : interrupted ? 130 : 1;
