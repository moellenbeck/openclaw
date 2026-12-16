import './portable-context.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';

const stats = () => JSON.parse(execFileSync('docker', ['compose', 'exec', '-T', 'remote', 'node', '-e',
  "fetch('http://127.0.0.1:8080/stats').then(r=>r.text()).then(console.log)"], { encoding: 'utf8' }));
const rpc = async (method, params) => {
  const response = await fetch(`${process.env.A2A_LAB_BASE}/a2a/v1`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer a2a-lab-synthetic-alpha' },
    body: JSON.stringify({ jsonrpc: '2.0', id: randomUUID(), method, params }),
    signal: AbortSignal.timeout(90_000),
  });
  const body = await response.json();
  assert.equal(body.error, undefined);
  return body.result;
};
const before = stats();
for (const [command, expected] of [['REMOTE_SUCCESS', 'TOOL_COMPLETED: Synthetic remote answer'],
  ['REMOTE_FAIL', 'TOOL_FAILED: Synthetic remote inference failure']]) {
  let { task } = await rpc('SendMessage', { message: {
    messageId: randomUUID(), role: 'ROLE_USER', parts: [{ text: `A2A_OUTBOUND_E2E ${command}` }],
  }, configuration: { returnImmediately: true } });
  const deadline = Date.now() + 90_000;
  while (['TASK_STATE_SUBMITTED', 'TASK_STATE_WORKING'].includes(task.status.state)) {
    assert.ok(Date.now() < deadline, 'gateway task timed out');
    await new Promise(resolve => setTimeout(resolve, 1_000));
    task = await rpc('GetTask', { id: task.id });
  }
  assert.equal(task.status.state, 'TASK_STATE_COMPLETED');
  assert.ok(task.artifacts.some(artifact => artifact.parts.some(part => part.text?.includes(expected))),
    'the model must receive the remote task result through the real message tool');
}
const cli = (...args) => JSON.parse(execFileSync('docker', ['compose', 'exec', '-T', 'gateway',
  'node', 'openclaw.mjs', '--profile', 'a2a-lab', 'message', ...args,
  '--channel', 'a2a', '--target', 'remote', '--json'], { encoding: 'utf8', timeout: 90_000 }));
const sent = cli('send', '--message', 'REMOTE_CLI');
assert.equal(sent.payload.readAvailable, false);
assert.equal(sent.payload.a2a.tracking, 'unavailable');
assert.equal(sent.payload.a2a.task, undefined);
const read = cli('read', '--message-id', sent.messageId);
assert.equal(read.payload.a2a.outcome, 'completed');
assert.equal(read.payload.a2a.task.id, sent.messageId);
const after = stats();
assert.equal(after.sends - before.sends, 3);
assert.equal(after.uniqueMessages - before.uniqueMessages, 3);
assert.equal(after.gets - before.gets, 3);
console.log(JSON.stringify({ realGateway: true, modelInvokedMessageTool: true,
  remoteAnswerReturnedToModel: true, remoteFailureReturnedToModel: true,
  cliSendAndRead: true, sends: 3, gets: 3, noResend: true }));
