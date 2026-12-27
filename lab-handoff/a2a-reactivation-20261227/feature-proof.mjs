// Run only inside a fresh credential-free, network-none Docker container.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';

const root = process.env.A2A_AUTHORITY_PROOF_ROOT ?? '/home/node/a2a-feature-proof';
const variant = process.env.A2A_FEATURE;
assert.ok(['streaming', 'cancellation'].includes(variant));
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
  message: { messageId: id, contextId: "proof-shared-context", role: 'ROLE_USER', parts: [{ text }] },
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
      report.modelCalls++;
      const call = report.modelCalls;
      const hold = call === 1;
      const write = (content, finish = null) => res.write(`data: ${JSON.stringify({ id: `synthetic-${call}`, object: 'chat.completion.chunk', created: 1, model: input.model, choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: finish }] })}\n\n`);
      if (hold) {
        heldEntered = true;
        stage('native-model-request-held', { call });
        res.on('close', () => { if (!res.writableEnded) heldDisconnected = true; });
        if (variant === 'streaming') {
          res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
          write('SYNTHETIC_PREVIEW');
        }
        await new Promise(resolve => { releaseHeld = resolve; });
      }
      if (res.destroyed) return;
      if (!res.headersSent) res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
      write(hold && variant === 'streaming' ? ' FINAL' : 'SYNTHETIC_NORMAL_COMPLETED', 'stop');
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
  if (variant === 'streaming') {
    const message = { ...send('stream', 'SYNTHETIC_STREAM'), method: 'SendStreamingMessage' };
    const response = await fetch(`${origin}/a2a/v1`, {
      method: 'POST', headers: { authorization: `Bearer ${oldToken}`, 'content-type': 'application/json' },
      body: JSON.stringify(message), signal: AbortSignal.timeout(180000),
    });
    assert.equal(response.status, 200);
    assert.ok(response.headers.get('content-type').includes('text/event-stream'));
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const events = [];
    let taskId;
    try {
      while (!events.some(event => event.result?.artifactUpdate)) {
        const { done, value } = await reader.read();
        assert.equal(done, false, 'Stream closed before native preview');
        buffer += decoder.decode(value, { stream: true });
        for (;;) {
          const end = buffer.indexOf('\n\n');
          if (end < 0) break;
          const frame = buffer.slice(0, end); buffer = buffer.slice(end + 2);
          const data = frame.split('\n').find(line => line.startsWith('data: '));
          if (data) events.push(JSON.parse(data.slice(6)));
        }
      }
      taskId = events.find(event => event.result?.task)?.result.task.id;
      assert.ok(taskId);
      assert.ok(JSON.stringify(events).includes('SYNTHETIC_PREVIEW'));
      assert.equal(report.modelCalls, 1);
      stage('native-preview-before-producer-completion', { taskId, modelCalls: 1 });
    } finally { await reader.cancel(); }
    assert.equal(heldDisconnected, false, 'Subscriber disconnect cancelled producer');
    const reconnect = await fetch(`${origin}/a2a/v1`, {
      method: 'POST', headers: { authorization: `Bearer ${oldToken}`, 'content-type': 'application/json' },
      body: JSON.stringify(rpc('SubscribeToTask', { id: taskId }, 'resume')), signal: AbortSignal.timeout(180000),
    });
    const finalText = reconnect.text();
    releaseHeld();
    const tail = await finalText;
    assert.ok(tail.includes('TASK_STATE_COMPLETED'));
    assert.ok(tail.includes('SYNTHETIC_PREVIEW FINAL'));
    const retained = await request(rpc('GetTask', { id: taskId }, 'retained'));
    assert.equal(completed(retained.body, 'SYNTHETIC_PREVIEW FINAL', 'GetTask').id, taskId);
    const replay = await request(send('stream', 'SYNTHETIC_STREAM'));
    assert.equal(completed(replay.body, 'SYNTHETIC_PREVIEW FINAL').id, taskId);
    assert.equal(report.modelCalls, 1);
    stage('reconnect-final-retained-and-replay', { taskId, modelCalls: 1 });
  } else {
    const initial = send('cancel-source', 'SYNTHETIC_CANCEL');
    initial.params.configuration = { returnImmediately: true };
    const admitted = await request(initial);
    assert.equal(admitted.status, 200);
    const taskId = admitted.body.result.task.id;
    await until('native request for cancellation', () => heldEntered);
    const neighborRequest = send('neighbor-source', 'SYNTHETIC_NEIGHBOR');
    neighborRequest.params.configuration = { returnImmediately: true };
    const neighbor = await request(neighborRequest);
    assert.equal(neighbor.status, 200);
    const neighborId = neighbor.body.result.task.id;
    assert.notEqual(neighborId, taskId);
    assert.equal(report.modelCalls, 1);
    const cancelled = await request(rpc('CancelTask', { id: taskId }, 'cancel'));
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.body.result.status.state, 'TASK_STATE_CANCELED', JSON.stringify(cancelled.body));
    await until('cancelled model connection closed', () => heldDisconnected);
    const neighborResult = await until('queued neighbor completed', async () => {
      const value = await request(rpc('GetTask', { id: neighborId }, 'neighbor'));
      return value.body.result?.status.state === 'TASK_STATE_COMPLETED' ? value : false;
    });
    completed(neighborResult.body, 'SYNTHETIC_NORMAL_COMPLETED', 'GetTask');
    assert.equal(report.modelCalls, 2);
    const retained = await request(rpc('GetTask', { id: taskId }, 'retained'));
    assert.equal(retained.body.result.status.state, 'TASK_STATE_CANCELED');
    const replay = await request(initial);
    assert.equal(replay.body.result.task.id, taskId);
    assert.equal(replay.body.result.task.status.state, 'TASK_STATE_CANCELED');
    assert.equal(report.modelCalls, 2);
    stage('exact-source-cancel-model-closure-neighbor-and-replay', { taskId, neighborId, modelCalls: 2 });
  }
  assert.equal(report.fixtureError, undefined);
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
