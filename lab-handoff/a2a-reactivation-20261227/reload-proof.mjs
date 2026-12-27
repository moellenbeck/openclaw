// Run only inside a fresh credential-free, network-none Docker container.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';

const root = process.env.A2A_AUTHORITY_PROOF_ROOT ?? '/home/node/a2a-authority-proof';
const variant = process.env.A2A_AUTHORITY_PROOF_VARIANT ?? 'candidate';
const origin = 'http://127.0.0.1:18899';
const configFile = path.join(root, 'state/openclaw.json');
const oldToken = 'synthetic-alpha-before';
const newToken = 'synthetic-alpha-after';
const betaToken = 'synthetic-beta';
const report = { variant, startedAt: new Date().toISOString(), stages: [], modelCalls: 0, success: false };
let gateway;
let gatewayExit;
let gatewayLog = '';
let fixture;
let releaseHeld;
let heldEntered = false;
let heldDisconnected = false;
let ownsRoot = false;
const stage = (name, facts = {}) => {
  const entry = { name, at: new Date().toISOString(), ...facts };
  report.stages.push(entry);
  console.log(JSON.stringify(entry));
};
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(name, predicate, timeout = 120000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (gatewayExit) throw new Error(`Gateway exited while waiting for ${name}: ${JSON.stringify(gatewayExit)}`);
    const result = await predicate();
    if (result) return result;
    await delay(150);
  }
  throw new Error(`Timed out waiting for ${name}`);
}
const rpc = (method, params, id) => ({ jsonrpc: '2.0', id, method, params });
const send = (id, text) => rpc('SendMessage', {
  message: { messageId: id, contextId: `proof-${id}`, role: 'ROLE_USER', parts: [{ text }] },
}, id);
async function request(payload, token = oldToken, timeout = 240000) {
  const response = await fetch(`${origin}/a2a/v1`, {
    method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(payload), signal: AbortSignal.timeout(timeout),
  });
  const text = await response.text();
  let body;
  try { body = JSON.parse(text); } catch { body = { nonJson: text.slice(0, 1000) }; }
  return { status: response.status, body };
}
function completed(body, expectedText, method = 'SendMessage') {
  const task = method === 'GetTask' ? body?.result : body?.result?.task;
  assert.equal(task?.status?.state, 'TASK_STATE_COMPLETED', JSON.stringify(body));
  assert.ok(task.id);
  assert.ok(JSON.stringify(task.artifacts).includes(expectedText), 'Native final artifact missing');
  return task;
}
async function command(args, logName, timeout) {
  const child = spawn(process.execPath, ['openclaw.mjs', ...args], { cwd: '/work', env: runtimeEnv, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', x => { output += x; });
  child.stderr.on('data', x => { output += x; });
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, timeout);
  const exit = await new Promise(resolve => {
    child.once('error', error => resolve({ code: null, error: String(error) }));
    child.once('close', (code, signal) => resolve({ code, signal }));
  });
  clearTimeout(timer);
  await fs.writeFile(path.join(root, logName), output);
  assert.equal(timedOut, false, `${logName} timeout`);
  assert.equal(exit.code, 0, `${logName}: ${JSON.stringify(exit)}; inspect retained log`);
}
const runtimeEnv = {
  ...process.env, OPENCLAW_STATE_DIR: path.join(root, 'state'), OPENCLAW_CONFIG_PATH: configFile,
  OPENCLAW_SKIP_CRON: '1', OPENCLAW_GATEWAY_TOKEN: 'synthetic-gateway-token',
};

try {
  assert.equal(process.platform, 'linux', 'Docker Linux execution required');
  await fs.mkdir(root, { recursive: false, mode: 0o700 });
  ownsRoot = true;
  await fs.mkdir(path.join(root, 'state'), { mode: 0o700 });
  await fs.mkdir(path.join(root, 'workspace'), { mode: 0o700 });
  const config = {
    gateway: { mode: 'local', bind: 'loopback', port: 18899, auth: { mode: 'token', token: 'synthetic-gateway-token' }, controlUi: { enabled: false } },
    agents: { defaults: { workspace: path.join(root, 'workspace'), model: { primary: 'lab/fixture' }, skipBootstrap: true } },
    models: { mode: 'merge', providers: { lab: { baseUrl: 'http://127.0.0.1:18900/v1', apiKey: 'fixture-only', api: 'openai-completions', models: [{ id: 'fixture', name: 'Synthetic authority proof', reasoning: false, input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 32000, maxTokens: 1024 }] } } },
    tools: { allow: [], deny: ['group:runtime', 'group:fs', 'group:web', 'group:ui', 'group:automation', 'group:sessions', 'group:memory'] },
    plugins: { allow: ['a2a', 'openai'], entries: { a2a: { enabled: true }, openai: { enabled: true } } },
    channels: { a2a: { enabled: true, advertisedUrl: origin, replyTimeoutMs: 180000, rateLimitPerMinute: 0, peers: { alpha: { token: oldToken }, beta: { token: betaToken } } } },
    discovery: { mdns: { mode: 'off' } },
  };
  await fs.writeFile(configFile, JSON.stringify(config, null, 2), { mode: 0o600 });
  await command(['doctor', '--fix', '--non-interactive'], 'doctor.log', 240000);
  stage('fresh-state-initialized');

  fixture = http.createServer(async (req, res) => {
    try {
      assert.equal(req.method, 'POST');
      assert.equal(req.url, '/v1/chat/completions');
      let raw = '';
      for await (const chunk of req) { raw += chunk; assert.ok(raw.length < 4 * 1024 * 1024); }
      const input = JSON.parse(raw);
      const hold = input.messages.some(m => m.role === 'user' && JSON.stringify(m.content).includes('HOLD_AUTHORITY'));
      const content = hold ? 'SYNTHETIC_HELD_COMPLETED' : 'SYNTHETIC_NORMAL_COMPLETED';
      report.modelCalls++;
      const call = report.modelCalls;
      if (hold) {
        assert.equal(heldEntered, false, 'Duplicate held model invocation');
        heldEntered = true;
        stage('native-model-request-held', { call });
        res.on('close', () => { if (!res.writableEnded) heldDisconnected = true; });
        await new Promise(resolve => { releaseHeld = resolve; });
      }
      if (res.destroyed) return;
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
      res.write(`data: ${JSON.stringify({ id: `synthetic-${call}`, object: 'chat.completion.chunk', created: 1, model: input.model, choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: 'stop' }] })}\n\n`);
      res.end('data: [DONE]\n\n');
    } catch (error) {
      report.fixtureError = String(error);
      if (!res.destroyed) { res.writeHead(500); res.end('synthetic fixture failed'); }
    }
  });
  await new Promise((resolve, reject) => {
    fixture.once('error', reject);
    fixture.listen(18900, '127.0.0.1', resolve);
  });
  gateway = spawn(process.execPath, ['openclaw.mjs', 'gateway', 'run', '--port', '18899', '--bind', 'loopback'], { cwd: '/work', env: runtimeEnv, stdio: ['ignore', 'pipe', 'pipe'] });
  gateway.stdout.on('data', x => { gatewayLog += x; });
  gateway.stderr.on('data', x => { gatewayLog += x; });
  gateway.on('error', error => { gatewayExit = { error: String(error) }; });
  gateway.on('close', (code, signal) => { gatewayExit = { code, signal }; });
  await until('public Agent Card', async () => {
    try { const r = await fetch(`${origin}/.well-known/agent-card.json`, { signal: AbortSignal.timeout(2000) }); return r.ok && (await r.json()).supportedInterfaces?.length; }
    catch { return false; }
  }, 240000);
  stage('gateway-ready', { pid: gateway.pid });
  const seedReply = await request(send('seed', 'NORMAL_AUTHORITY_SEED'));
  assert.equal(seedReply.status, 200);
  const seed = completed(seedReply.body, 'SYNTHETIC_NORMAL_COMPLETED');
  assert.equal(report.modelCalls, 1);
  stage('seed-completed', { taskId: seed.id });
  const heldSend = send('held', 'HOLD_AUTHORITY');
  const batch = [heldSend, rpc('GetTask', { id: seed.id }, 'seed-read')];
  const pending = request(batch).then(value => ({ value }), error => ({ error: String(error) }));
  await until('held native model request', () => heldEntered);
  const logStart = gatewayLog.length;
  const nextConfig = JSON.parse(await fs.readFile(configFile, 'utf8'));
  nextConfig.channels.a2a.peers.alpha.token = newToken;
  await fs.writeFile(`${configFile}.next`, JSON.stringify(nextConfig, null, 2), { mode: 0o600 });
  await fs.rename(`${configFile}.next`, configFile);
  stage('rotation-written-via-normal-config-file');
  const observation = await until('reload decision while native work is held', () => {
    const logs = gatewayLog.slice(logStart);
    if (/config change requires channel reload.*deferring|config reload deferred:/.test(logs)) return 'deferred';
    if (/restarting a2a|config hot reload applied/.test(logs)) return 'restart-or-publication';
    return false;
  });
  report.reloadWhileHeld = observation;
  report.heldDisconnectedBeforeRelease = heldDisconnected;
  stage('reload-observed-with-admitted-work', { decision: observation, heldDisconnected });
  releaseHeld();
  const response = await pending;
  assert.ok(!response.error, response.error);
  report.batchResponse = response.value;
  assert.equal(response.value.status, 200, 'Admitted batch response must not be overwritten by 401');
  assert.ok(Array.isArray(response.value.body));
  const held = completed(response.value.body.find(x => x.id === 'held'), 'SYNTHETIC_HELD_COMPLETED');
  assert.equal(completed(response.value.body.find(x => x.id === 'seed-read'), 'SYNTHETIC_NORMAL_COMPLETED', 'GetTask').id, seed.id);
  assert.equal(report.modelCalls, 2);
  stage('admitted-batch-completed', { taskId: held.id, modelCalls: report.modelCalls });
  await until('normal reload application', () => /config hot reload applied|config change applied/.test(gatewayLog.slice(logStart)), 120000);
  stage('reload-applied', { channelRestartObserved: /restarting a2a/.test(gatewayLog.slice(logStart)) });
  const retained = await until('new credential serving retained task', async () => {
    const r = await request(rpc('GetTask', { id: held.id }, 'retained'), newToken, 10000);
    return r.status === 200 && r.body.result?.id === held.id ? r : false;
  });
  completed(retained.body, 'SYNTHETIC_HELD_COMPLETED', 'GetTask');
  assert.equal((await request(rpc('GetTask', { id: held.id }, 'old'), oldToken)).status, 401);
  const foreign = await request(rpc('GetTask', { id: held.id }, 'foreign'), betaToken);
  assert.equal(foreign.body.error?.code, -32001);
  const replay = await request(heldSend, newToken);
  assert.equal(replay.status, 200);
  assert.equal(completed(replay.body, 'SYNTHETIC_HELD_COMPLETED').id, held.id);
  assert.equal(report.modelCalls, 2, 'Replay must not invoke model again');
  stage('new-auth-old-auth-peer-isolation-replay-verified', { modelCalls: report.modelCalls });
  const fresh = await request(send('after', 'NORMAL_AFTER_RELOAD'), newToken);
  assert.equal(fresh.status, 200);
  completed(fresh.body, 'SYNTHETIC_NORMAL_COMPLETED');
  assert.equal(report.modelCalls, 3);
  assert.equal(report.fixtureError, undefined);
  stage('fresh-run-after-reload-completed', { modelCalls: report.modelCalls });
  report.success = true;
} catch (error) {
  report.error = error.stack ?? String(error);
  process.exitCode = 1;
} finally {
  releaseHeld?.();
  if (gateway && !gatewayExit) {
    gateway.kill('SIGTERM');
    const deadline = Date.now() + 45000;
    while (!gatewayExit && Date.now() < deadline) await delay(100);
    if (!gatewayExit) {
      gateway.kill('SIGKILL'); report.forcedGatewayCleanup = true;
      await new Promise(resolve => gateway.once('close', resolve));
      report.success = false;
      report.error ??= 'Gateway did not finish graceful shutdown within 45 seconds';
      process.exitCode = 1;
    }
  }
  fixture?.closeAllConnections();
  await new Promise(resolve => fixture ? fixture.close(resolve) : resolve());
  report.gatewayExit = gatewayExit;
  if (report.success && gatewayExit?.code !== 0) {
    report.success = false;
    report.error = `Gateway cleanup did not exit cleanly: ${JSON.stringify(gatewayExit)}`;
    process.exitCode = 1;
  }
  report.finishedAt = new Date().toISOString();
  report.reloadLog = gatewayLog.split('\n').filter(line => /reload|restarting a2a|A2A|a2a.*(start|stop)/i.test(line));
  if (ownsRoot) {
    await fs.writeFile(path.join(root, 'gateway.log'), gatewayLog);
    await fs.writeFile(path.join(root, 'report.json'), JSON.stringify(report, null, 2));
  }
  console.log(JSON.stringify({ success: report.success, error: report.error, report: path.join(root, 'report.json') }));
}
