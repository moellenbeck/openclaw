import './portable-context.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
const stats = service => JSON.parse(execFileSync('docker', ['compose', 'exec', '-T', service, 'node', '-e',
  "fetch('http://127.0.0.1:8080/stats').then(r=>r.text()).then(console.log)"], { encoding: 'utf8' }));
const rpc = async (method, params) => {
  const response = await fetch(`${process.env.A2A_LAB_BASE}/a2a/v1`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer a2a-lab-synthetic-alpha' },
    body: JSON.stringify({ jsonrpc: '2.0', id: randomUUID(), method, params }), signal: AbortSignal.timeout(90_000),
  });
  const body = await response.json();
  assert.equal(body.error, undefined, JSON.stringify(body.error));
  return body.result;
};
const remoteBefore = stats('remote');
const modelBefore = stats('model');
let { task } = await rpc('SendMessage', { message: { messageId: randomUUID(), role: 'ROLE_USER', parts: [{ text: 'A2A_OUTBOUND_QUESTION_E2E' }] }, configuration: { returnImmediately: true } });
console.log(JSON.stringify({ stage: 'accepted', taskId: task.id }));
const deadline = Date.now() + 90_000;
while (['TASK_STATE_SUBMITTED', 'TASK_STATE_WORKING'].includes(task.status.state)) {
  assert.ok(Date.now() < deadline, `task ${task.id} remained ${task.status.state}`);
  await new Promise(resolve => setTimeout(resolve, 500));
  task = await rpc('GetTask', { id: task.id });
}
assert.equal(task.status.state, 'TASK_STATE_COMPLETED');
assert.ok(task.artifacts.some(artifact => artifact.parts.some(part => part.text?.includes('OUTBOUND_QUESTION_COMPLETED'))));
const remoteAfter = stats('remote');
assert.equal(remoteAfter.sends - remoteBefore.sends, 2);
assert.equal(remoteAfter.tasks - remoteBefore.tasks, 1);
assert.equal(remoteAfter.continuations - remoteBefore.continuations, 1);
assert.equal(stats('model').calls - modelBefore.calls, 3);
console.log(JSON.stringify({ realMessageTool: true, remoteQuestionReturnedToModel: true, answerContinuesSameTask: true, tasks: 1, sends: 2, continuations: 1, modelCalls: 3 }));
