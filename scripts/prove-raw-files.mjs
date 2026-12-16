import './portable-context.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import { inputFile, outputFile } from './raw-file-fixtures.mjs';
const base = process.env.A2A_LAB_BASE;
const file = process.env.COMPOSE_FILE;
const compose = (...args) => execFileSync('docker', ['compose', '-f', file, ...args], { encoding: 'utf8', timeout: 180_000 });
const stats = service => JSON.parse(compose('exec', '-T', service, 'node', '-e', "fetch('http://127.0.0.1:8080/stats').then(r=>r.text()).then(console.log)"));
const raw = async (method, params, peer = 'alpha') => {
  const response = await fetch(`${base}/a2a/v1`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer a2a-lab-synthetic-${peer}` }, body: JSON.stringify({ jsonrpc: '2.0', id: randomUUID(), method, params }), signal: AbortSignal.timeout(90_000) });
  assert.equal(response.status, 200); return response.json();
};
const rpc = async (...args) => { const body = await raw(...args); assert.equal(body.error, undefined, JSON.stringify(body.error)); return body.result; };
const wait = async task => {
  const deadline = Date.now() + 90_000;
  while (['TASK_STATE_SUBMITTED', 'TASK_STATE_WORKING'].includes(task.status.state)) {
    assert.ok(Date.now() < deadline); await new Promise(resolve => setTimeout(resolve, 300)); task = await rpc('GetTask', { id: task.id });
  }
  assert.equal(task.status.state, 'TASK_STATE_COMPLETED', JSON.stringify(task.status)); return task;
};
const send = parts => ({ message: { messageId: randomUUID(), role: 'ROLE_USER', contextId: `raw-${randomUUID()}`, parts }, configuration: { returnImmediately: true } });
const parts = task => task.artifacts.flatMap(artifact => artifact.parts);
const text = task => parts(task).map(part => part.text ?? '').join('\n');
const checksum = bytes => createHash('sha256').update(bytes).digest('hex');
const nativeRaw = { raw: inputFile.toString('base64'), filename: 'input.png', mediaType: 'image/png' };
const before = stats('model'); const peerBefore = stats('remote');
const card = await (await fetch(`${base}/.well-known/agent-card.json`)).json();
if (process.argv.includes('--disabled')) {
  assert.deepEqual(card.defaultInputModes, ['text/plain']); assert.deepEqual(card.defaultOutputModes, ['text/plain']);
  assert.equal((await raw('SendMessage', send([nativeRaw]))).error?.code, -32602);
  assert.equal((await raw('SendMessage', send([{ url: 'http://remote:8080/files/input.png' }]))).error?.code, -32602);
  assert.equal(stats('model').calls, before.calls); assert.equal(stats('remote').fileGets, peerBefore.fileGets);
  const omitted = await wait((await rpc('SendMessage', send([{ text: 'A2A_RAW_OUTPUT_SMALL' }]))).task);
  assert.match(text(omitted), /RAW_TEXT_PRESERVED/); assert.match(text(omitted), /attachments omitted: raw file transfer is disabled/);
  assert.ok(parts(omitted).every(part => !('raw' in part) && !('url' in part)));
  console.log(JSON.stringify({ defaultOff: true, cardTextOnly: true, noInboundModelOrPeerIO: true, replyOmissionVisible: true }));
} else {
  assert.ok(card.defaultInputModes.includes('application/octet-stream'));
  for (const invalid of [[{ url: 'http://remote:8080/files/input.png' }], [{ raw: 'Zh==' }], [{ raw: Buffer.alloc(128 * 1024 + 1).toString('base64') }], Array.from({ length: 3 }, () => ({ raw: Buffer.alloc(100 * 1024).toString('base64') })), Array.from({ length: 9 }, () => nativeRaw)]) {
    assert.equal((await raw('SendMessage', send(invalid))).error?.code, -32602);
  }
  assert.equal(stats('model').calls, before.calls); assert.equal(stats('remote').fileGets, peerBefore.fileGets);
  const message = send([nativeRaw]);
  const first = await wait((await rpc('SendMessage', message)).task);
  const part = parts(first).find(part => 'raw' in part);
  assert.ok(part); assert.equal(part.filename, 'a2a-output.bin');
  assert.equal(checksum(Buffer.from(part.raw, 'base64')), checksum(outputFile));
  assert.ok(parts(first).every(part => !('url' in part)));
  assert.equal(stats('model').fileImageInputs - before.fileImageInputs, 1);
  assert.equal((await raw('GetTask', { id: first.id }, 'beta')).error?.code, -32001);
  const ordered = await wait((await rpc('SendMessage', send([{ text: 'A2A_RAW_ORDER' }, { ...nativeRaw, filename: 'first.png' }, { text: 'RAW_BETWEEN' }, { ...nativeRaw, filename: 'second.png' }]))).task);
  assert.match(text(ordered), /RAW_ORDER_OK/);
  for (const mode of ['LARGE', 'REMOTE']) {
    const omitted = await wait((await rpc('SendMessage', send([{ text: `A2A_RAW_OUTPUT_${mode}` }]))).task);
    assert.match(text(omitted), /RAW_TEXT_PRESERVED/); assert.match(text(omitted), /attachments omitted/);
    assert.ok(parts(omitted).every(part => !('raw' in part) && !('url' in part)));
  }
  assert.equal(stats('remote').fileGets, peerBefore.fileGets);
  const outboundBefore = stats('remote');
  const outbound = await wait((await rpc('SendMessage', send([{ text: 'A2A_FILE_SEND_E2E' }]))).task);
  assert.match(text(outbound), /FILE_SEND_COMPLETED/);
  assert.equal(stats('remote').hostedBytes - outboundBefore.hostedBytes, outputFile.length);
  assert.equal(stats('remote').sends - outboundBefore.sends, 1);
  assert.equal(stats('remote').rawFileSends - outboundBefore.rawFileSends, 1);
  assert.equal(stats('remote').urlFileSends, outboundBefore.urlFileSends);
  const calls = stats('model').calls;
  console.log(JSON.stringify({ rawFileOnlyNativeImage: true, bytes: outputFile.length, sha256: checksum(outputFile), mixedOrder: true, rejectBeforeModelOrFetch: true, replyOmissionVisible: true, nativeToolRawSend: true }));
  if (!process.argv.includes('--no-restart')) {
    compose('restart', 'gateway'); compose('exec', '-T', 'gateway', 'node', '/lab-scripts/wait-ready.mjs', '--recover-lab-crash-loop');
    assert.deepEqual(await rpc('GetTask', { id: first.id }), first);
    assert.deepEqual((await rpc('SendMessage', message)).task, first);
    assert.equal(stats('model').calls, calls);
    assert.equal((await raw('GetTask', { id: first.id }, 'beta')).error?.code, -32001);
    console.log(JSON.stringify({ restartRetainsRaw: true, replayDoesNotInfer: true, peerIsolation: true }));
  }
}
