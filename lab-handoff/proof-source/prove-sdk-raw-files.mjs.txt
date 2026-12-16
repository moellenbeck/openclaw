import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { AgentCard, SendMessageRequest, Task, GetTaskRequest } from '@a2a-js/sdk';
import { ClientFactory } from '@a2a-js/sdk/client';
import { inputFile, outputFile } from './raw-file-fixtures.mjs';
const base = 'http://gateway:18789';
const card = AgentCard.fromJSON(await (await fetch(`${base}/.well-known/agent-card.json`)).json());
const client = await new ClientFactory().createFromAgentCard(card);
const options = { signal: AbortSignal.timeout(90_000), serviceParameters: { Authorization: 'Bearer a2a-lab-synthetic-alpha' } };
const request = SendMessageRequest.fromJSON({ message: { messageId: randomUUID(), role: 'ROLE_USER', contextId: `sdk-file-${randomUUID()}`, parts: [{ raw: inputFile.toString('base64'), filename: 'input.png', mediaType: 'image/png' }] }, configuration: { returnImmediately: true } });
let task = Task.toJSON(await client.sendMessage(request, options));
const deadline = Date.now() + 90_000;
while (['TASK_STATE_SUBMITTED', 'TASK_STATE_WORKING'].includes(task.status.state)) {
  assert.ok(Date.now() < deadline);
  await new Promise(resolve => setTimeout(resolve, 1000));
  task = Task.toJSON(await client.getTask(GetTaskRequest.fromJSON({ id: task.id }), options));
}
assert.equal(task.status.state, 'TASK_STATE_COMPLETED', JSON.stringify(task));
const part = task.artifacts.flatMap(artifact => artifact.parts).find(part => part.raw !== undefined);
assert.equal(part.filename, 'a2a-output.bin');
const checksum = bytes => createHash('sha256').update(bytes).digest('hex');
assert.equal(checksum(Buffer.from(part.raw, "base64")), checksum(outputFile));
console.log(JSON.stringify({ client: '@a2a-js/sdk@1.3.0', filePartRoundTrip: true, filename: part.filename, bytes: outputFile.length }));
