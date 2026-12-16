import http from 'node:http';
import { randomUUID, createHash } from 'node:crypto';
import { inputFile, outputFile as legacyOutputFile } from './file-fixtures.mjs';
import { outputFile as rawOutputFile } from './raw-file-fixtures.mjs';
const outputFile = process.env.A2A_RAW_FILES_LAB === '1' ? rawOutputFile : legacyOutputFile;
import { remotePeer } from './remote-peer.mjs';

const tasks = new Map();
const messages = new Map();
let sends = 0;
let gets = 0;
let continuations = 0;
let fileGets = 0;
let fileRedirects = 0;
let hostedBytes = 0;
let rawFileSends = 0;
let urlFileSends = 0;
const push = new Map();
const pushModes = new Map();
http.createServer(async (req, res) => {
  res.setHeader('content-type', 'application/json');
  if (req.method === 'GET' && req.url === '/push-stats') {
    res.end(JSON.stringify(Object.fromEntries(push))); return;
  }
  if (req.method === 'POST' && req.url?.startsWith('/push-control/')) {
    const url = new URL(req.url, 'http://remote:8080');
    pushModes.set(url.pathname.slice('/push-control/'.length), url.searchParams.get('mode'));
    res.end('{}'); return;
  }
  if (req.method === 'POST' && req.url?.startsWith('/push/')) {
    const url = new URL(req.url, 'http://remote:8080');
    const key = url.pathname.slice('/push/'.length);
    let body = '';
    for await (const chunk of req) body += chunk;
    const payload = JSON.parse(body);
    const records = push.get(key) ?? [];
    const mode = pushModes.get(key) ?? url.searchParams.get('mode') ?? 'ok';
    const status = mode === 'fail' || (mode === 'retry' && records.length < 2) ? 503 : mode === 'redirect' ? 302 : 204;
    records.push({ state: payload.task?.status.state, taskId: payload.task?.id, fields: Object.keys(payload), fingerprint: createHash('sha256').update(body).digest('hex'), authenticated: req.headers.authorization === 'Bearer lab-push-secret', tokenMatched: req.headers['x-a2a-notification-token'] === 'lab-push-token', status });
    push.set(key, records.slice(-100));
    res.writeHead(status, mode === 'redirect' ? { location: 'http://remote:8080/push/redirect-target' } : {}).end(); return;
  }
  if (req.method === 'GET' && req.url === '/stats') {
    res.end(JSON.stringify({ sends, gets, uniqueMessages: messages.size, continuations, tasks: tasks.size, fileGets, fileRedirects, hostedBytes, rawFileSends, urlFileSends }));
    return;
  }
  if (req.method === 'GET' && req.url?.startsWith('/files/')) {
    if (req.headers.authorization !== `Bearer ${remotePeer.outboundToken}`) {
      res.writeHead(401).end('{}'); return;
    }
    if (req.url === '/files/redirect') {
      fileRedirects++;
      res.writeHead(302, { location: 'http://model:8080/stats' }).end(); return;
    }
    if (req.url === '/files/input.png') {
      fileGets++;
      res.writeHead(200, { 'content-type': 'image/png', 'content-length': inputFile.length });
      res.end(inputFile); return;
    }
    res.writeHead(404).end('{}'); return;
  }
  if (req.method !== 'POST' || req.url !== '/a2a/v1') {
    res.writeHead(404).end('{}'); return;
  }
  if (req.headers.authorization !== `Bearer ${remotePeer.outboundToken}`) {
    res.writeHead(401).end('{}'); return;
  }
  let body = '';
  for await (const chunk of req) body += chunk;
  const rpc = JSON.parse(body);
  const reply = result => res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result }));
  const error = code => res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, error: { code, message: 'Fixture RPC error' } }));
  if (rpc.method === 'SendMessage') {
    sends++;
    const message = rpc.params.message;
    const previous = messages.get(message.messageId);
    if (previous) { reply({ task: tasks.get(previous).task }); return; }
    if (message.taskId) {
      const record = tasks.get(message.taskId);
      if (!record) { error(-32001); return; }
      if (record.task.status.state !== 'TASK_STATE_INPUT_REQUIRED' || !message.parts.some(part => part.text === 'EU')) { error(-32602); return; }
      continuations++;
      messages.set(message.messageId, message.taskId);
      record.task.status = { state: 'TASK_STATE_WORKING' };
      reply({ task: record.task }); return;
    }
    const file = message.parts.find(part => part.raw !== undefined || part.url);
    if (file) {
      let bytes;
      if (file.url) {
        urlFileSends++;
        const url = new URL(file.url);
        if (url.origin !== 'http://ingress:8080' || url.pathname !== '/a2a/v1') { error(-32602); return; }
        const response = await fetch(url, { headers: { authorization: `Bearer ${remotePeer.token}` }, redirect: 'error' });
        if (!response.ok) { error(-32602); return; }
        bytes = Buffer.from(await response.arrayBuffer());
      } else { rawFileSends++; bytes = Buffer.from(file.raw, 'base64'); }
      const hash = value => createHash('sha256').update(value).digest('hex');
      if (hash(bytes) !== hash(outputFile)) { error(-32602); return; }
      hostedBytes += bytes.length;
    }
    const id = randomUUID();
    const question = message.parts.some(part => part.text === 'REMOTE_QUESTION');
    const task = { id, contextId: message.contextId, status: question
      ? { state: 'TASK_STATE_INPUT_REQUIRED', message: { messageId: randomUUID(), role: 'ROLE_AGENT', taskId: id, parts: [{ text: 'Which region: EU or US?' }] } }
      : { state: 'TASK_STATE_WORKING' }, artifacts: [] };
    tasks.set(id, { task, question, file: Boolean(file), fail: message.parts.some(part => part.text?.includes('REMOTE_FAIL')) });
    messages.set(message.messageId, id);
    reply({ task }); return;
  }
  if (rpc.method === 'GetTask') {
    gets++;
    const record = tasks.get(rpc.params.id);
    if (!record) { error(-32001); return; }
    if (record.task.status.state === 'TASK_STATE_INPUT_REQUIRED') { reply(record.task); return; }
    record.task.status = record.fail
      ? { state: 'TASK_STATE_FAILED', message: { messageId: randomUUID(), role: 'ROLE_AGENT', parts: [{ text: 'Synthetic remote inference failure' }] } }
      : { state: 'TASK_STATE_COMPLETED' };
    if (!record.fail) record.task.artifacts = [{ artifactId: 'answer', parts: [{ text: record.file ? 'FILE_REMOTE_COMPLETED' : record.question ? 'Synthetic remote continued in EU' : 'Synthetic remote answer' }] }];
    reply(record.task); return;
  }
  error(-32601);
}).listen(8080, '0.0.0.0');
