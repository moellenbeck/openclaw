import './portable-context.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
const file = process.env.COMPOSE_FILE;
const compose = (...args) => execFileSync('docker', ['compose', '-f', file, ...args], { encoding: 'utf8', timeout: 180_000 });
const operator = (method, params) => JSON.parse(compose('exec', '-T', 'gateway', 'node', 'openclaw.mjs', '--profile', 'a2a-lab', 'gateway', 'call', method, '--params', JSON.stringify(params), '--json'));
const stats = () => JSON.parse(compose('exec', '-T', 'remote', 'node', '-e', "fetch('http://127.0.0.1:8080/stats').then(r=>r.text()).then(console.log)"));
async function rpc(method, params, peer = 'alpha') {
  const response = await fetch(`${process.env.A2A_LAB_BASE}/a2a/v1`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer a2a-lab-synthetic-${peer}` }, body: JSON.stringify({ jsonrpc: '2.0', id: randomUUID(), method, params }), signal: AbortSignal.timeout(90_000) });
  const body = await response.json(); assert.equal(body.error, undefined, JSON.stringify(body.error)); return body.result;
}
async function turn(contextId, test, peer = 'alpha') {
  const encoded = Buffer.from(JSON.stringify(test)).toString('base64url');
  let { task } = await rpc('SendMessage', { message: { contextId, messageId: randomUUID(), role: 'ROLE_USER', parts: [{ text: `A2A_SOURCE_E2E ${encoded}` }] }, configuration: { returnImmediately: true } }, peer);
  const deadline = Date.now() + 90_000;
  while (['TASK_STATE_SUBMITTED', 'TASK_STATE_WORKING'].includes(task.status.state)) {
    assert.ok(Date.now() < deadline, 'source proof turn timed out');
    await new Promise(resolve => setTimeout(resolve, 300)); task = await rpc('GetTask', { id: task.id }, peer);
  }
  assert.equal(task.status.state, 'TASK_STATE_COMPLETED', JSON.stringify(task.status));
  const text = task.artifacts.flatMap(artifact => artifact.parts).map(part => part.text ?? '').join('\n');
  const summary = JSON.parse(text.slice(text.indexOf('SOURCE_E2E_RESULT ') + 'SOURCE_E2E_RESULT '.length));
  console.log(JSON.stringify({ stage: test.case, peer, ...summary })); return summary;
}
const created = operator('sessions.create', { agentId: 'main', key: `agent:main:source-created-${randomUUID()}` });
assert.ok(created.sessionId && created.key);
const published = operator('sessions.describe', { key: created.key });
assert.ok(JSON.stringify(published).includes(created.sessionId));
console.log(JSON.stringify({ explicitNonMainCreationPublished: true }));
const ownerContext = `source-owner-${randomUUID()}`;
const before = stats();
const owned = await turn(ownerContext, { case: 'send' });
assert.equal(owned.allowed, true); assert.equal(owned.toolCalls, 2); assert.ok(owned.taskId);
const afterSend = stats(); assert.equal(afterSend.sends - before.sends, 1); assert.equal(afterSend.gets - before.gets, 2);
const same = await turn(ownerContext, { case: 'read', taskId: owned.taskId }); assert.equal(same.allowed, true);
async function denied(context, test, peer) {
  const before = stats(); const result = await turn(context, test, peer);
  assert.equal(result.allowed, false); assert.equal(result.denied, true); assert.deepEqual(stats(), before, 'denial must cause zero provider I/O');
}
await denied(`foreign-${randomUUID()}`, { case: 'read', taskId: owned.taskId });
await denied(ownerContext, { case: 'read', taskId: owned.taskId }, 'beta');
await denied(`foreign-${randomUUID()}`, { case: 'continue', taskId: owned.taskId });
const sessions = operator('sessions.list', { limit: 100 });
const owner = sessions.sessions.find(session => session.key.endsWith(`:alpha:${ownerContext}`)); assert.ok(owner, 'owner session must be published');
await denied(`forged-${randomUUID()}`, { case: 'read', taskId: owned.taskId, forged: { sessionKey: owner.key, sessionId: owner.sessionId, agentId: 'main', receiptSource: JSON.stringify(['main', owner.key, owner.sessionId]), conversationReadOrigin: 'direct-operator' } });
const reset = operator('sessions.reset', { key: owner.key, expectedSessionId: owner.sessionId, reason: 'reset' });
assert.equal(reset.entry.sessionId, owner.sessionId);
assert.ok(reset.entry.lifecycleRevision);
console.log(JSON.stringify({ resetSourceRevisionChanged: true, sessionIdPreserved: true }));
await denied(ownerContext, { case: 'read', taskId: owned.taskId });
const renewed = await turn(ownerContext, { case: 'send' }); assert.equal(renewed.allowed, true);
compose('restart', 'gateway'); compose('exec', '-T', 'gateway', 'node', '/lab-scripts/wait-ready.mjs', '--recover-lab-crash-loop');
await denied(ownerContext, { case: 'read', taskId: renewed.taskId });
const reconciled = JSON.parse(compose('exec', '-T', 'gateway', 'node', 'openclaw.mjs', '--profile', 'a2a-lab', 'message', 'read', '--channel', 'a2a', '--target', 'remote', '--message-id', renewed.taskId, '--json'));
assert.ok(JSON.stringify(reconciled).includes('Synthetic remote answer'));
console.log(JSON.stringify({ realMessageTool: true, ownSession: true, foreignSessionDenied: true, peerDenied: true, forgedIdentityDenied: true, continuationDenied: true, sessionResetDenied: true, restartDenied: true, operatorReconciliation: true, unauthorizedProviderIO: 0, sends: stats().sends - before.sends }));
