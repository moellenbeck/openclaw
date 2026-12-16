import './portable-context.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';

const compose = (...args) => execFileSync('docker', ['compose', ...args], { encoding: 'utf8', timeout: 120_000 });
const stats = service => JSON.parse(compose('exec', '-T', service, 'node', '-e',
  "fetch('http://127.0.0.1:8080/stats').then(r=>r.text()).then(console.log)"));
const rpc = async (method, params, peer = 'alpha') => {
  const response = await fetch(`${process.env.A2A_LAB_BASE}/a2a/v1`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer a2a-lab-synthetic-${peer}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: randomUUID(), method, params }), signal: AbortSignal.timeout(90_000),
  });
  return response.json();
};
let priorTerminalRetained = false;
if (fs.existsSync('evidence/proof-last.json')) {
  const prior = JSON.parse(fs.readFileSync('evidence/proof-last.json', 'utf8'));
  if (Date.now() - Date.parse(prior.task.status.timestamp) < 24 * 60 * 60 * 1000) {
    assert.deepEqual((await rpc('GetTask', { id: prior.task.id })).result, prior.task);
    priorTerminalRetained = true;
  }
}
const before = { model: stats('model'), remote: stats('remote') };
const message = { messageId: randomUUID(), role: 'ROLE_USER',
  parts: [{ text: 'A2A_OUTBOUND_E2E A2A_CRASH_E2E REMOTE_SUCCESS' }] };
const sent = await rpc('SendMessage', { message, configuration: { returnImmediately: true } });
assert.equal(sent.error, undefined);
const taskId = sent.result.task.id;
const deadline = Date.now() + 90_000;
while (stats('model').pending.length === 0) {
  assert.ok(Date.now() < deadline, 'model never reached the post-tool crash boundary');
  await new Promise(resolve => setTimeout(resolve, 500));
}
assert.equal(stats('remote').sends - before.remote.sends, 1);
assert.equal(stats('model').calls - before.model.calls, 2);
fs.writeFileSync('evidence/recovery-receipt.json', JSON.stringify({ taskId, message, before }, null, 2));
compose('kill', '-s', 'SIGKILL', 'gateway');
compose('start', 'gateway');
console.log(compose('exec', '-T', 'gateway', 'node', '/lab-scripts/wait-ready.mjs', '--recover-lab-crash-loop').trim());
const recovered = await rpc('GetTask', { id: taskId });
assert.equal(recovered.error, undefined, 'accepted task must survive a hard crash');
assert.equal(recovered.result.id, taskId);
assert.equal(recovered.result.status.state, 'TASK_STATE_FAILED');
assert.match(recovered.result.status.message.parts[0].text, /outcome may be unknown/);
assert.equal((await rpc('GetTask', { id: taskId }, 'beta')).error.code, -32001);
const replay = await rpc('SendMessage', { message, configuration: { returnImmediately: true } });
assert.deepEqual(replay.result.task, recovered.result);
compose('restart', 'gateway');
console.log(compose('exec', '-T', 'gateway', 'node', '/lab-scripts/wait-ready.mjs', '--recover-lab-crash-loop').trim());
assert.deepEqual((await rpc('GetTask', { id: taskId })).result, recovered.result);
assert.deepEqual((await rpc('SendMessage', { message, configuration: { returnImmediately: true } })).result.task, recovered.result);
assert.equal(stats('remote').sends - before.remote.sends, 1, 'recovery must not repeat a tool effect');
assert.equal(stats('model').calls - before.model.calls, 2, 'recovery must not restart inference');
console.log(JSON.stringify({ hardCrashAfterToolEffect: true, taskIdentityRetained: true,
  outcomeReportedUnknown: true, peerIsolation: true, persistedAcrossSecondRestart: true,
  priorTerminalRetained, replayWithoutExecution: true, remoteEffects: 1, modelCalls: 2 }));
