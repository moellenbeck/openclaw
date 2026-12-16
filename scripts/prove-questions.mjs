import './portable-context.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { observedQueuedContext } from './observe-queued.mjs';
const stats = () => JSON.parse(execFileSync('docker', ['compose', 'exec', '-T', 'model', 'node', '-e',
  "fetch('http://127.0.0.1:8080/stats').then(r=>r.text()).then(console.log)"], { encoding: 'utf8' }));
const rawRpc = async (method, params, peer = 'alpha') => {
  const response = await fetch(`${process.env.A2A_LAB_BASE}/a2a/v1`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer a2a-lab-synthetic-${peer}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: randomUUID(), method, params }), signal: AbortSignal.timeout(90_000),
  });
  return response.json();
};
const rpc = async (...args) => { const body = await rawRpc(...args); assert.equal(body.error, undefined, JSON.stringify(body.error)); return body.result; };
const wait = async (task) => {
  const deadline = Date.now() + 90_000;
  while (['TASK_STATE_SUBMITTED', 'TASK_STATE_WORKING'].includes(task.status.state)) {
    assert.ok(Date.now() < deadline, `task ${task.id} remained ${task.status.state}`);
    await new Promise(resolve => setTimeout(resolve, 500));
    task = await rpc('GetTask', { id: task.id });
  }
  return task;
};
const message = (text, rest = {}) => ({ messageId: randomUUID(), role: 'ROLE_USER', parts: [{ text }], ...rest });
let before = stats();
const queued = process.env.A2A_QUESTION_QUEUE === '1';
const contextId = `ctx-${randomUUID()}`;
let blocker;
if (queued) {
  ({ task: blocker } = await rpc('SendMessage', { message: message('A2A_QUEUE_BLOCKER', { contextId }), configuration: { returnImmediately: true } }));
  const deadline = Date.now() + 90_000;
  while (stats().pending.length === 0) {
    assert.ok(Date.now() < deadline, 'queue blocker did not start');
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  assert.equal(stats().calls - before.calls, 1);
}
const initial = message('A2A_QUESTION_E2E', { contextId });
let { task } = await rpc('SendMessage', { message: initial, configuration: { returnImmediately: true } });
console.log(JSON.stringify({ stage: 'accepted', taskId: task.id, messageId: initial.messageId }));
if (blocker) {
  const deadline = Date.now() + 90_000;
  let observedQueue = false;
  while (!observedQueue) {
    assert.ok(Date.now() < deadline, 'native queued question input was not observed');
    observedQueue = await observedQueuedContext(contextId);
    if (!observedQueue) await new Promise(resolve => setTimeout(resolve, 500));
  }
  console.log(JSON.stringify({ stage: 'native-queue-observed', taskId: task.id }));
  assert.equal(stats().calls - before.calls, 1, 'queued task must not run ahead of the active turn');
  execFileSync('docker', ['compose', 'exec', '-T', 'model', 'node', '-e', "fetch('http://127.0.0.1:8080/release',{method:'POST'}).then(r=>r.text()).then(console.log)"]);
  assert.equal((await wait(blocker)).status.state, 'TASK_STATE_COMPLETED');
  before = { ...before, calls: before.calls + 1 };
}
task = await wait(task);
assert.equal(task.status.state, 'TASK_STATE_INPUT_REQUIRED', JSON.stringify(task));
const taskId = task.id;
const firstQuestion = task.status.message.messageId;
console.log(JSON.stringify({ stage: 'first-question', taskId, questionId: firstQuestion }));
assert.ok(task.status.message.parts.some(part => part.text?.includes('Choose a region')));
const invalid = await rawRpc('SendMessage', { message: message('region: EU', { taskId }) });
assert.ok(invalid.error, 'an incomplete answer must be rejected');
assert.equal((await rpc('GetTask', { id: taskId })).status.message.messageId, firstQuestion);
assert.equal(stats().calls - before.calls, 1);
const first = { message: message('region: EU\nname: Demo', { taskId, contextId: task.contextId }), configuration: { returnImmediately: true } };
assert.equal((await rawRpc('SendMessage', first, 'beta')).error?.code, -32001);
task = await wait((await rpc('SendMessage', first)).task);
assert.equal(task.status.state, 'TASK_STATE_INPUT_REQUIRED', JSON.stringify(task));
assert.notEqual(task.status.message.messageId, firstQuestion);
const secondQuestion = task.status.message.messageId;
console.log(JSON.stringify({ stage: 'second-question', taskId, questionId: secondQuestion }));
assert.equal((await rpc('SendMessage', first)).task.status.message.messageId, secondQuestion);
assert.equal(stats().calls - before.calls, 2);
task = await wait((await rpc('SendMessage', { message: message('Yes', { taskId }), configuration: { returnImmediately: true } })).task);
assert.equal(task.id, taskId);
assert.equal(task.status.state, 'TASK_STATE_COMPLETED', JSON.stringify(task));
assert.ok(task.artifacts.some(artifact => artifact.parts.some(part => part.text?.includes('QUESTIONS_COMPLETED: EU Demo Yes'))));
assert.equal(stats().calls - before.calls, 3);
assert.equal((await rpc('SendMessage', { message: initial })).task.id, taskId);
execFileSync('docker', ['compose', 'restart', 'gateway'], { timeout: 120_000 });
execFileSync('docker', ['compose', 'exec', '-T', 'gateway', 'node', '/lab-scripts/wait-ready.mjs', '--recover-lab-crash-loop'], { timeout: 120_000 });
assert.deepEqual((await rpc('SendMessage', first)).task, task);
assert.equal(stats().calls - before.calls, 3);
console.log(JSON.stringify({ nativeAskUser: true, queuedBehindActiveRun: queued, multiQuestionAnswers: true, sameTaskContinuation: true,
  peerIsolation: true, invalidAnswerPreservesQuestion: true, previousAnswerReplay: true, persistedAnswerReplay: true, modelCalls: 3 }));
