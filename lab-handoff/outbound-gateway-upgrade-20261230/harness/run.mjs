import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';

const root = '/home/node/a2a-reset-proof';
const protocol = process.env.PROOF_PEER_PROTOCOL ?? 'v1';
const variant = process.env.PROOF_VARIANT ?? 'candidate-c31ca408eb8';
const upgrade = process.env.PROOF_UPGRADE === '1';
let runtimeDir = upgrade ? '/home/node/stable/node_modules/openclaw' : '/work';
const origin = 'http://127.0.0.1:18899';
const configFile = path.join(root, 'state/openclaw.json');
const report = { variant, protocol, upgrade, sourceCommit: 'c31ca408eb8efb5fbe8ea36251352e2ea721dd55', startedAt: new Date().toISOString(), stages: [], success: false };
const counters = { sends: 0, gets: 0, rejectedNegotiations: 0, requests: 0 };
const tasks = new Map();
const toolObservations = [];
const wire = [];
let modelCalls = 0;
let gateway;
let gatewayExit;
let gatewayLog = '';
let model;
let peer;
let ownsRoot = false;
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const env = { ...process.env, OPENCLAW_STATE_DIR: path.join(root, 'state'), OPENCLAW_CONFIG_PATH: configFile,
  OPENCLAW_SKIP_CRON: '1', OPENCLAW_GATEWAY_TOKEN: 'synthetic-reset-gateway' };
function stage(name, facts = {}) {
  const entry = { name, at: new Date().toISOString(), ...facts };
  report.stages.push(entry);
  console.log(JSON.stringify(entry));
}
async function until(name, predicate, timeout = 180000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (gatewayExit) throw new Error(`Gateway exited while waiting for ${name}: ${JSON.stringify(gatewayExit)}`);
    const result = await predicate();
    if (result) return result;
    await delay(150);
  }
  throw new Error(`Timed out: ${name}`);
}
async function body(req) {
  let raw = '';
  for await (const chunk of req) { raw += chunk; assert.ok(Buffer.byteLength(raw) < 4 * 1024 * 1024); }
  return JSON.parse(raw);
}
async function listen(server, port) {
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
}
async function command(args, name, timeout = 180000) {
  const child = spawn(process.execPath, ['openclaw.mjs', ...args], { cwd: runtimeDir, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '', stderr = '', timedOut = false;
  child.stdout.on('data', x => { stdout += x; });
  child.stderr.on('data', x => { stderr += x; });
  const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, timeout);
  const exit = await new Promise(resolve => {
    child.once('error', error => resolve({ error: String(error) }));
    child.once('close', (code, signal) => resolve({ code, signal }));
  });
  clearTimeout(timer);
  await fs.writeFile(path.join(root, `${name}.stdout`), stdout);
  await fs.writeFile(path.join(root, `${name}.stderr`), stderr);
  assert.equal(timedOut, false, `${name} timed out`);
  assert.equal(exit.code, 0, `${name} failed: ${JSON.stringify(exit)}; inspect retained stderr`);
  return stdout;
}
async function operator(method, params, name) {
  return JSON.parse(await command(['gateway', 'call', method, '--params', JSON.stringify(params), '--json'], name));
}
async function rpc(method, params, peerName = 'alpha') {
  const id = randomUUID();
  const response = await fetch(`${origin}/a2a/v1`, {
    method: 'POST', headers: { authorization: `Bearer synthetic-reset-${peerName}`, 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }), signal: AbortSignal.timeout(180000),
  });
  assert.equal(response.status, 200);
  const value = await response.json();
  assert.equal(value.id, id);
  assert.equal(value.error, undefined, JSON.stringify(value.error));
  return value.result;
}
function textContent(value) {
  return typeof value === 'string' ? value : (value ?? []).filter(x => x.type === 'text').map(x => x.text).join('\n');
}
async function hookRecords() {
  try { return (await fs.readFile(path.join(root, 'tool-hook-observations.jsonl'), 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line)); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
}
async function turn(contextId, test, peerName = 'alpha') {
  const hookOffset = (await hookRecords()).length;
  const nonce = randomUUID();
  const encoded = Buffer.from(JSON.stringify({ ...test, nonce })).toString('base64url');
  let { task } = await rpc('SendMessage', {
    message: { contextId, messageId: randomUUID(), role: 'ROLE_USER', parts: [{ text: `A2A_RESET_PROOF ${encoded}` }] },
    configuration: { returnImmediately: true },
  }, peerName);
  await until(`native turn ${test.case}`, async () => {
    task = await rpc('GetTask', { id: task.id }, peerName);
    return !['TASK_STATE_SUBMITTED', 'TASK_STATE_WORKING'].includes(task.status.state);
  });
  assert.equal(task.status.state, 'TASK_STATE_COMPLETED', JSON.stringify(task.status));
  const text = task.artifacts.flatMap(x => x.parts).map(x => x.text ?? '').join('\n');
  const match = text.match(/RESET_PROOF_RESULT (\{[^\n]+\})/);
  assert.ok(match, 'Native final artifact missing proof summary');
  const summary = JSON.parse(match[1]);
  assert.equal(summary.nonce, nonce);
  assert.equal(summary.toolCalls, 1, 'Expected exactly one real message-tool invocation');
  assert.ok(toolObservations.some(x => x.nonce === nonce), 'Model did not observe a real tool result');
  const hooks = await until(`tool observation ${test.case}`, async () => {
    const rows = (await hookRecords()).slice(hookOffset);
    return rows.some(x => x.phase === 'after') ? rows : false;
  }, 10000);
  assert.equal(hooks.filter(x => x.phase === 'before').length, 1);
  assert.equal(hooks.filter(x => x.phase === 'after').length, 1);
  const beforeHook = hooks.find(x => x.phase === 'before');
  const afterHook = hooks.find(x => x.phase === 'after');
  assert.equal(afterHook.action, test.action);
  assert.ok(afterHook.runId); assert.ok(afterHook.toolCallId); assert.ok(afterHook.sessionKey); assert.ok(afterHook.sessionId);
  assert.equal(beforeHook.toolCallId, afterHook.toolCallId);
  if (test.action === 'read') {
    assert.equal(afterHook.taskId, test.taskId);
    assert.equal(afterHook.idempotencyKey, `synthetic-read-key:${test.taskId}`);
    assert.equal(beforeHook.idempotencyKey, afterHook.idempotencyKey);
  }
  summary.hook = afterHook;
  stage(test.case, { peer: peerName, ...summary });
  return summary;
}
async function denied(context, taskId, name, peerName = 'alpha') {
  const before = { ...counters };
  const result = await turn(context, { case: name, action: 'read', taskId }, peerName);
  assert.equal(result.allowed, false, `${name}: old task result remained readable`);
  assert.equal(result.denied, true, `${name}: denial was not the receipt boundary`);
  assert.deepEqual(counters, before, `${name}: rejected read must cause zero peer I/O`);
  stage(`${name}-zero-peer-io`, { delta: 0 });
  return result;
}
async function startGateway() {
  gatewayExit = undefined;
  gateway = spawn(process.execPath, ['openclaw.mjs', 'gateway', 'run', '--port', '18899', '--bind', 'loopback'], { cwd: runtimeDir, env, stdio: ['ignore', 'pipe', 'pipe'] });
  gateway.stdout.on('data', x => { gatewayLog += x; });
  gateway.stderr.on('data', x => { gatewayLog += x; });
  gateway.once('error', error => { gatewayExit = { error: String(error) }; });
  gateway.once('close', (code, signal) => { gatewayExit = { code, signal }; });
  await until('Gateway Agent Card', async () => {
    try { const r = await fetch(`${origin}/.well-known/agent-card.json`, { signal: AbortSignal.timeout(1500) }); return r.ok && (await r.json()).supportedInterfaces?.length; }
    catch { return false; }
  }, 240000);
  stage('gateway-ready', { pid: gateway.pid });
}
async function stopGateway() {
  if (!gateway || gatewayExit) return;
  gateway.kill('SIGTERM');
  const deadline = Date.now() + 45000;
  while (!gatewayExit && Date.now() < deadline) await delay(100);
  if (!gatewayExit) {
    gateway.kill('SIGKILL');
    await new Promise(resolve => gateway.once('close', resolve));
    throw new Error('Gateway did not finish graceful shutdown');
  }
  assert.equal(gatewayExit.code, 0, JSON.stringify(gatewayExit));
}

try {
  assert.equal(process.platform, 'linux', 'Run only inside credential-free Linux Docker');
  assert.ok(['v1', 'legacy', 'legacy-no-id'].includes(protocol));
  await fs.mkdir(root, { mode: 0o700 }); ownsRoot = true;
  await fs.mkdir(path.join(root, 'state'), { mode: 0o700 });
  await fs.mkdir(path.join(root, 'workspace'), { mode: 0o700 });
  const config = {
    gateway: { mode: 'local', bind: 'loopback', port: 18899, auth: { mode: 'token', token: 'synthetic-reset-gateway' }, controlUi: { enabled: false } },
    agents: { defaults: { workspace: path.join(root, 'workspace'), model: { primary: 'lab/fixture' }, skipBootstrap: true } },
    models: { mode: 'merge', providers: { lab: { baseUrl: 'http://127.0.0.1:18900/v1', apiKey: 'fixture-only', api: 'openai-completions', models: [{ id: 'fixture', name: 'Synthetic reset proof', reasoning: false, input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 32000, maxTokens: 1024 }] } } },
    tools: { allow: ['message'], deny: ['group:runtime', 'group:fs', 'group:web', 'group:ui', 'group:automation', 'group:sessions', 'group:memory'] },
    plugins: { allow: ['a2a', 'openai', 'replay-probe'], load: { paths: [path.join(root, 'replay-probe.ts')] }, entries: { a2a: { enabled: true }, openai: { enabled: true }, 'replay-probe': { enabled: true } } },
    channels: { a2a: { enabled: true, advertisedUrl: origin, replyTimeoutMs: 180000, rateLimitPerMinute: 0, peers: {
      alpha: { token: 'synthetic-reset-alpha' }, beta: { token: 'synthetic-reset-beta' },
      remote: { token: 'synthetic-remote-inbound', outboundToken: 'synthetic-remote-outbound', url: 'http://127.0.0.1:18901/a2a/v1' },
    } } }, discovery: { mdns: { mode: 'off' } },
  };
  await fs.copyFile('/tmp/replay-probe.ts', path.join(root, 'replay-probe.ts'));
  await fs.writeFile(configFile, JSON.stringify(config, null, 2), { mode: 0o600 });
  await command(['doctor', '--fix', '--non-interactive'], 'doctor', 240000);
  stage('fresh-state-initialized');
  peer = http.createServer(async (req, res) => {
    try {
      assert.equal(req.method, 'POST'); assert.equal(req.url, '/a2a/v1');
      assert.equal(req.headers.authorization, 'Bearer synthetic-remote-outbound');
      const request = await body(req); counters.requests++;
      const wireVersion = req.headers['a2a-version'];
      assert.equal(wireVersion, undefined, 'Existing send/read contract must not add version selection');
      wire.push({ id: request.id, method: request.method, version: wireVersion ?? null, runtime: runtimeDir === '/work' ? 'candidate' : 'stable', params: request.params, taskId: request.params.id ?? null, at: new Date().toISOString() });
      res.setHeader('content-type', 'application/json');
      if (protocol !== 'v1' && ['SendMessage', 'GetTask'].includes(request.method)) {
        counters.rejectedNegotiations++;
        res.end(JSON.stringify({ jsonrpc: '2.0', ...(protocol === 'legacy-no-id' ? {} : { id: request.id }), error: { code: -32601, message: 'Synthetic older peer method unavailable' } })); return;
      }
      let result;
      if (request.method === (protocol === 'v1' ? 'SendMessage' : 'message/send')) {
        counters.sends++;
        const message = request.params.message;
        assert.equal(message.role, 'ROLE_USER');
        assert.equal(message.contextId, 'ctx-oc-remote');
        assert.equal(message.parts[0].text, 'Synthetic outbound reset task');
        assert.equal(request.params.configuration.returnImmediately, true);
        const id = `synthetic-remote-task-${counters.sends}`;
        assert.equal(message.kind, undefined); assert.equal(message.parts[0].kind, undefined);
        const task = { id, contextId: message.contextId, ...(protocol !== 'v1' ? { kind: 'task' } : {}), status: { state: protocol !== 'v1' ? 'completed' : 'TASK_STATE_COMPLETED' }, artifacts: [{ parts: [{ ...(protocol !== 'v1' ? { kind: 'text' } : {}), text: `Synthetic remote answer ${id}` }] }] };
        tasks.set(id, task);
        result = protocol === 'v1' ? { task } : { ...task, kind: 'task' };
      } else {
        assert.equal(request.method, protocol === 'v1' ? 'GetTask' : 'tasks/get');
        assert.equal(request.params.historyLength, 0);
        counters.gets++;
        result = tasks.get(request.params.id); assert.ok(result, 'Unknown synthetic task');
      }
      res.end(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }));
    } catch (error) { report.peerError = String(error); res.writeHead(500).end('{}'); }
  });
  model = http.createServer(async (req, res) => {
    try {
      assert.equal(req.method, 'POST'); assert.equal(req.url, '/v1/chat/completions');
      const request = await body(req); const call = ++modelCalls;
      const start = request.messages.findLastIndex(x => x.role === 'user' && textContent(x.content).includes('A2A_RESET_PROOF '));
      assert.ok(start >= 0, 'Unexpected model invocation');
      const encoded = textContent(request.messages[start].content).match(/A2A_RESET_PROOF ([A-Za-z0-9_-]+)/)[1];
      const test = JSON.parse(Buffer.from(encoded, 'base64url').toString());
      const results = request.messages.slice(start).filter(x => x.role === 'tool');
      let delta, finish;
      if (!results.length) {
        assert.ok(request.tools?.some(x => x.function?.name === 'message'), 'Native message tool unavailable');
        const args = { action: test.action, channel: 'a2a', target: 'remote', ...(test.action === 'send' ? { message: 'Synthetic outbound reset task' } : { messageId: test.taskId }) };
        delta = { role: 'assistant', tool_calls: [{ index: 0, id: `proof-tool-${call}`, type: 'function', function: { name: 'message', arguments: JSON.stringify(args) } }] };
        finish = 'tool_calls';
      } else {
        assert.equal(results.length, 1);
        const raw = textContent(results[0].content);
        let value; try { value = JSON.parse(raw); } catch { value = { error: raw }; }
        const summary = { nonce: test.nonce, toolCalls: results.length,
          taskId: value.taskId ?? value.messageId,
          readAvailable: value.readAvailable === true,
          allowed: typeof value.text === 'string' && value.text === `Synthetic remote answer ${test.taskId}`,
          denied: /SendMessage receipt from this exact agent\/session incarnation/.test(raw),
          error: Boolean(value.error), resultKeys: Object.keys(value).sort(),
        };
        toolObservations.push(summary);
        delta = { role: 'assistant', content: `RESET_PROOF_RESULT ${JSON.stringify(summary)}` }; finish = 'stop';
      }
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
      res.write(`data: ${JSON.stringify({ id: `synthetic-${call}`, object: 'chat.completion.chunk', created: 1, model: request.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
      res.end('data: [DONE]\n\n');
    } catch (error) { report.modelError = String(error); if (!res.headersSent) res.writeHead(500); res.end(); }
  });
  await listen(peer, 18901); await listen(model, 18900);
  await startGateway();
  const context = `reset-owner-${randomUUID()}`;
  if (upgrade) {
    const baseline = await turn(context, { case: 'stable-native-send', action: 'send' });
    assert.equal(counters.sends, 1);
    assert.equal(counters.gets, 0);
    const before = await operator('sessions.list', { limit: 100 }, 'upgrade-sessions-before');
    const owner = before.sessions.find(x => x.key.endsWith(`:alpha:${context}`)); assert.ok(owner);
    const history = await operator('chat.history', { sessionKey: owner.key, limit: 30 }, 'upgrade-history-before');
    assert.ok(history.messages?.length > 0);
    const beforeConfig = JSON.parse(await fs.readFile(configFile, 'utf8'));
    await stopGateway();
    await fs.cp(path.join(root, 'state'), path.join(root, 'stable-state-backup'), { recursive: true, errorOnExist: true });
    stage('stable-stopped-state-backed-up', { baselineTaskId: baseline.taskId ?? null, sessionId: owner.sessionId, historyMessages: history.messages.length });
    runtimeDir = '/work';
    await command(['doctor', '--fix', '--non-interactive'], 'upgrade-doctor', 240000);
    const migratedConfig = JSON.parse(await fs.readFile(configFile, 'utf8'));
    assert.deepEqual(migratedConfig.channels.a2a, beforeConfig.channels.a2a, 'Upgrade changed existing A2A configuration');
    await command(['doctor', '--fix', '--non-interactive'], 'upgrade-doctor-repeat', 240000);
    const repeatConfig = JSON.parse(await fs.readFile(configFile, 'utf8'));
    assert.deepEqual(repeatConfig.channels.a2a, beforeConfig.channels.a2a);
    await startGateway();
    const after = await operator('sessions.list', { limit: 100 }, 'upgrade-sessions-after');
    const preserved = after.sessions.find(x => x.key === owner.key); assert.ok(preserved);
    assert.equal(preserved.sessionId, owner.sessionId);
    const preservedHistory = await operator('chat.history', { sessionKey: owner.key, limit: 30 }, 'upgrade-history-after');
    assert.deepEqual(preservedHistory.messages, history.messages, 'Upgrade changed existing native conversation history');
    report.upgradeProof = { from: '2026.12.21', to: report.sourceCommit, peerUnchanged: true, configPreserved: true, doctorRepeated: true, sessionId: owner.sessionId, historyMessages: history.messages.length, historyPreserved: true };
    stage('upgrade-preserved-config-session-history', report.upgradeProof);
    await denied(context, 'synthetic-remote-task-1', 'pre-upgrade-task-no-receipt-denied');
  }
  const sent = await turn(context, { case: 'originating-send', action: 'send' });
  assert.equal(sent.readAvailable, true, 'Actual send did not confer a receipt'); assert.ok(sent.taskId);
  assert.equal(counters.sends, upgrade ? 2 : 1); assert.equal(counters.gets, 0);
  const read = await turn(context, { case: 'originating-read', action: 'read', taskId: sent.taskId });
  assert.equal(read.allowed, true); assert.equal(counters.gets, 1);
  await denied(`foreign-${randomUUID()}`, sent.taskId, 'foreign-session-denied');
  await denied(context, sent.taskId, 'foreign-peer-denied', 'beta');
  const controlContext = `reset-control-${randomUUID()}`;
  const control = await turn(controlContext, { case: 'independent-source-send', action: 'send' });
  assert.equal(control.readAvailable, true);
  const sessions = await operator('sessions.list', { limit: 100 }, 'sessions-before-reset');
  const owner = sessions.sessions.find(x => x.key.endsWith(`:alpha:${context}`)); assert.ok(owner);
  report.beforeReset = { key: owner.key, sessionId: owner.sessionId, lifecycleRevision: owner.lifecycleRevision ?? null };
  const beforeResetCounts = { ...counters };
  const reset = await operator('sessions.reset', { key: owner.key, expectedSessionId: owner.sessionId, reason: 'reset' }, 'actual-sessions-reset');
  assert.equal(reset.entry.sessionId, owner.sessionId);
  assert.ok(reset.entry.lifecycleRevision);
  assert.notEqual(reset.entry.lifecycleRevision, owner.lifecycleRevision);
  report.afterReset = { sessionId: reset.entry.sessionId, lifecycleRevision: reset.entry.lifecycleRevision };
  assert.deepEqual(counters, beforeResetCounts, 'Reset must not contact the peer');
  stage('real-reset-preserved-id-changed-revision', { before: report.beforeReset, after: report.afterReset });
  const replay = await denied(context, sent.taskId, 'post-reset-old-task-same-key-denied');
  assert.equal(replay.hook.idempotencyKey, read.hook.idempotencyKey);
  assert.equal(replay.hook.sessionKey, read.hook.sessionKey);
  assert.equal(replay.hook.sessionId, read.hook.sessionId);
  assert.equal(replay.hook.sessionId, owner.sessionId);
  assert.notEqual(replay.hook.runId, read.hook.runId);
  assert.notEqual(replay.hook.toolCallId, read.hook.toolCallId);
  report.readKeyProof = { previous: read.hook, afterReset: replay.hook, keyUnchanged: true, sessionIdUnchanged: true, newRun: true, peerIoDelta: 0 };
  stage('previous-read-key-reused-in-new-turn', report.readKeyProof);
  const after = await operator('sessions.list', { limit: 100 }, 'sessions-after-reset-turn');
  const afterOwner = after.sessions.find(x => x.key === owner.key);
  assert.equal(afterOwner?.sessionId, owner.sessionId, 'Post-reset turn must retain the same session ID');
  assert.equal(afterOwner?.lifecycleRevision, reset.entry.lifecycleRevision);
  stage('post-reset-turn-retained-reset-identity');
  const reconciled = JSON.parse(await command(['message', 'read', '--channel', 'a2a', '--target', 'remote', '--message-id', sent.taskId, '--json'], 'operator-reconciliation'));
  assert.ok(JSON.stringify(reconciled).includes(`Synthetic remote answer ${sent.taskId}`));
  assert.equal(counters.gets, beforeResetCounts.gets + 1);
  stage('explicit-operator-reconciliation-allowed');
  assert.equal((await turn(controlContext, { case: 'independent-source-read-after-reset', action: 'read', taskId: control.taskId })).allowed, true);
  const renewed = await turn(context, { case: 'post-reset-new-send', action: 'send' });
  assert.equal(renewed.readAvailable, true); assert.notEqual(renewed.taskId, sent.taskId);
  const renewedRead = await turn(context, { case: 'post-reset-new-read', action: 'read', taskId: renewed.taskId });
  assert.equal(renewedRead.allowed, true);
  assert.equal(renewedRead.hook.sessionId, owner.sessionId);
  assert.notEqual(renewedRead.hook.idempotencyKey, read.hook.idempotencyKey);
  assert.equal(counters.sends, upgrade ? 4 : 3);
  await stopGateway(); stage('gateway-stopped-for-restart', { exit: gatewayExit });
  await startGateway();
  await denied(context, renewed.taskId, 'post-restart-old-task-denied');
  assert.equal(report.modelError, undefined); assert.equal(report.peerError, undefined);
  report.success = true;
} catch (error) {
  report.error = error.stack ?? String(error); process.exitCode = 1;
} finally {
  try { await stopGateway(); } catch (error) { report.cleanupError = String(error); report.success = false; process.exitCode = 1; }
  for (const server of [model, peer]) { server?.closeAllConnections(); if (server?.listening) await new Promise(resolve => server.close(resolve)); }
  report.gatewayExit = gatewayExit; report.modelCalls = modelCalls; report.peerCounters = counters;
  report.keyObservationBoundary = 'documented before_tool_call rewrite and after_tool_call observation; native message tool preserves the supplied key into message.action';
  report.finishedAt = new Date().toISOString();
  report.wallTimeMs = Date.parse(report.finishedAt) - Date.parse(report.startedAt);
  if (ownsRoot) {
    await fs.writeFile(path.join(root, 'report.json'), JSON.stringify(report, null, 2));
    await fs.writeFile(path.join(root, 'gateway.log'), gatewayLog);
    await fs.writeFile(path.join(root, 'peer-requests.jsonl'), wire.map(x => JSON.stringify(x)).join('\n') + '\n');
    await fs.writeFile(path.join(root, 'tool-observations.json'), JSON.stringify(toolObservations, null, 2));
  }
  console.log(JSON.stringify({ success: report.success, error: report.error, cleanupError: report.cleanupError, counters }));
}
