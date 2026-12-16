import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { AgentCard, GetTaskRequest, SendMessageRequest, StreamResponse, SubscribeToTaskRequest } from '@a2a-js/sdk';
import { ClientFactory } from '@a2a-js/sdk/client';
import { JsonRpcTaskNotFoundError, JsonRpcUnsupportedOperationError } from '@a2a-js/sdk/errors';

const base = 'http://gateway:18789';
const card = await (await fetch(`${base}/.well-known/agent-card.json`)).json();
assert.equal(card.capabilities.streaming, true);
for (const endpoint of card.supportedInterfaces) {
  endpoint.url = `${base}/a2a/v1`;
}
const client = await new ClientFactory().createFromAgentCard(AgentCard.fromJSON(card));
const options = (peer = 'alpha') => ({
  signal: AbortSignal.timeout(90_000),
  serviceParameters: { Authorization: `Bearer a2a-lab-synthetic-${peer}` },
});
const stats = async () => (await fetch('http://model:8080/stats')).json();
const before = await stats();
const request = SendMessageRequest.fromJSON({
  message: {
    messageId: `sdk-${randomUUID()}`,
    role: 'ROLE_USER',
    parts: [{ text: 'A2A_LAB_CASE: Prüfe die Antwort über den offiziellen SDK-Client.' }],
  },
});
const textOf = artifact => artifact?.parts?.map(part => part.text ?? '').join('') ?? '';
const next = async stream => {
  const event = await stream.next();
  assert.equal(event.done, false, 'stream ended before expected event');
  return StreamResponse.toJSON(event.value);
};
const initialStream = client.sendMessageStream(request, options());
let task;
let initialEvents = 0;
try {
  while (true) {
    const event = await next(initialStream);
    if (initialEvents++ === 0) {
      assert.ok(event.task, 'initial event must contain the task');
      task = event.task;
    } else {
      assert.equal(event.task, undefined, 'only the first event may be a task');
    }
    if (textOf(event.artifactUpdate?.artifact).includes('Labor Fortschritt.')) break;
  }
} finally {
  await initialStream.return();
}
assert.equal((await stats()).calls - before.calls, 1);
const subscription = SubscribeToTaskRequest.fromJSON({ id: task.id });
await assert.rejects(client.resubscribeTask(subscription, options('beta')).next(), JsonRpcTaskNotFoundError);

const reconnect = client.resubscribeTask(subscription, options());
const replay = client.sendMessageStream(request, options());
for (const stream of [reconnect, replay]) {
  const first = await next(stream);
  assert.equal(first.task.id, task.id);
  assert.ok(first.task.artifacts.some(artifact => textOf(artifact).includes('Labor Fortschritt.')));
}
const completion = async stream => {
  let finalText = '';
  let finalState;
  for await (const response of stream) {
    const event = StreamResponse.toJSON(response);
    assert.equal(event.task, undefined, 'task snapshots must not replace stream events');
    if (event.artifactUpdate) {
      assert.equal(event.artifactUpdate.taskId, task.id);
      finalText = textOf(event.artifactUpdate.artifact);
    }
    if (event.statusUpdate) finalState = event.statusUpdate.status.state;
  }
  assert.equal(finalState, 'TASK_STATE_COMPLETED');
  assert.ok(finalText.includes('Antwort bestätigt.'));
};
const completions = [completion(reconnect), completion(replay)];
await fetch('http://model:8080/release', { method: 'POST' });
await Promise.all(completions);
const terminal = await client.getTask(GetTaskRequest.fromJSON({ id: task.id }), options());
assert.equal(terminal.id, task.id);
await assert.rejects(client.resubscribeTask(subscription, options()).next(), JsonRpcUnsupportedOperationError);
assert.equal((await stats()).calls - before.calls, 1);
console.log(JSON.stringify({ client: '@a2a-js/sdk@1.3.0', nativePreview: true, reconnect: true,
  replayWithoutExecution: true, peerIsolation: true, terminalSubscribeRejected: true, modelCallsDelta: 1 }));
