import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { AgentCard, GetTaskRequest, ListTasksRequest, ListTasksResponse, SendMessageRequest, StreamResponse, SubscribeToTaskRequest, Task } from '@a2a-js/sdk';
import { ClientFactory } from '@a2a-js/sdk/client';
import { JsonRpcTaskNotFoundError, JsonRpcUnsupportedOperationError, JsonRpcRequestMalformedError } from '@a2a-js/sdk/errors';

const phase = process.argv[2];
const shared = JSON.parse(process.env.INTEROP_CASE ?? '{}');
const card = AgentCard.fromJSON(await (await fetch('http://gateway:18789/.well-known/agent-card.json')).json());
const client = await new ClientFactory().createFromAgentCard(card);
const options = (peer = 'alpha') => ({ signal: AbortSignal.timeout(90_000), serviceParameters: { Authorization: `Bearer a2a-lab-synthetic-${peer}` } });
const stats = async () => (await fetch('http://model:8080/stats')).json();
const textOf = artifact => artifact?.parts?.map(p => p.text ?? '').join('') ?? '';
const next = async stream => { const event = await stream.next(); assert.equal(event.done, false); return StreamResponse.toJSON(event.value); };
const list = async (params, peer = 'alpha') => ListTasksResponse.toJSON(await client.listTasks(ListTasksRequest.fromJSON(params), options(peer)));

if (phase === 'prepare') {
  const before = await stats();
  const contextId = `interop-${randomUUID()}`;
  const messageId = randomUUID();
  const request = SendMessageRequest.fromJSON({ message: { contextId, messageId, role: 'ROLE_USER', parts: [{ text: 'A2A_CROSS_CLIENT_JS' }] } });
  const stream = client.sendMessageStream(request, options());
  const first = await next(stream);
  assert.ok(first.task);
  try {
    while (true) {
      const event = await next(stream);
      if (textOf(event.artifactUpdate?.artifact).includes('Labor Fortschritt.')) break;
    }
  } finally { await stream.return(); }
  const page = await list({ contextId, status: 'TASK_STATE_WORKING', historyLength: 0 });
  assert.deepEqual(page.tasks.map(t => t.id), [first.task.id]);
  assert.equal((await stats()).calls - before.calls, 1);
  console.log(JSON.stringify({ client: '@a2a-js/sdk@1.3.0', contextId, jsTaskId: first.task.id, jsMessageId: messageId, baselineCalls: before.calls }));
} else {
  if (phase === 'finish') {
    const request = SubscribeToTaskRequest.fromJSON({ id: shared.pythonTaskId });
    await assert.rejects(client.resubscribeTask(request, options('beta')).next(), JsonRpcTaskNotFoundError);
    const stream = client.resubscribeTask(request, options());
    const first = await next(stream);
    assert.equal(first.task.id, shared.pythonTaskId);
    assert.ok(first.task.artifacts.some(a => textOf(a).includes('Labor Fortschritt.')));
    const complete = (async () => {
      let state;
      let text;
      for await (const response of stream) {
        const event = StreamResponse.toJSON(response);
        if (event.statusUpdate) state = event.statusUpdate.status.state;
        if (event.artifactUpdate) text = textOf(event.artifactUpdate.artifact);
      }
      assert.equal(state, 'TASK_STATE_COMPLETED');
      assert.ok(text.includes('Antwort bestätigt.'));
    })();
    await fetch('http://model:8080/release', { method: 'POST' });
    await complete;
  }
  assert.ok(['finish', 'verify'].includes(phase));
  const params = { contextId: shared.contextId, status: 'TASK_STATE_COMPLETED', pageSize: 1, includeArtifacts: true, historyLength: 0 };
  const first = await list(params);
  assert.equal(first.totalSize, 2);
  assert.equal(first.tasks.length, 1);
  assert.ok(first.nextPageToken);
  const second = await list({ ...params, pageToken: first.nextPageToken });
  assert.equal(second.nextPageToken ?? '', '');
  assert.deepEqual(new Set([...first.tasks, ...second.tasks].map(t => t.id)), new Set([shared.jsTaskId, shared.pythonTaskId]));
  const task = Task.toJSON(await client.getTask(GetTaskRequest.fromJSON({ id: shared.pythonTaskId }), options()));
  assert.ok(task.artifacts.some(a => textOf(a).includes('Antwort bestätigt.')));
  const timestamp = task.status.timestamp;
  assert.equal((await list({ contextId: shared.contextId, statusTimestampAfter: timestamp })).totalSize, 1);
  assert.equal((await list({ contextId: shared.contextId, statusTimestampAfter: timestamp.slice(0, -1) + '000001Z' })).totalSize ?? 0, 0);
  assert.equal((await list(params, 'beta')).totalSize ?? 0, 0);
  await assert.rejects(client.getTask(GetTaskRequest.fromJSON({ id: shared.jsTaskId }), options('beta')), JsonRpcTaskNotFoundError);
  await assert.rejects(client.listTasks(ListTasksRequest.fromJSON({ ...params, pageToken: first.nextPageToken }), options('beta')), JsonRpcRequestMalformedError);
  await assert.rejects(client.listTasks(ListTasksRequest.fromJSON({ pageSize: 101 }), options()), JsonRpcRequestMalformedError);
  await assert.rejects(client.resubscribeTask(SubscribeToTaskRequest.fromJSON({ id: shared.jsTaskId }), options()).next(), JsonRpcUnsupportedOperationError);
  assert.equal((await stats()).calls - shared.baselineCalls, 2);
  console.log(JSON.stringify({ client: '@a2a-js/sdk@1.3.0', phase, sameTasks: true, pagination: true, exactCutoff: true, peerIsolation: true, errors: true, modelCallsDelta: 2 }));
}
