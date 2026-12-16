import './portable-context.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {execFileSync} from 'node:child_process';
const host = process.argv.includes('--host');
const base = host ? process.env.A2A_LAB_BASE : 'http://127.0.0.1:18789';
const receipt = host ? 'evidence/proof-last.json' : '/lab/proof-last.json';
const modelRequest = async (endpoint, method = 'GET') => {
  if (!host) return (await fetch(`http://model:8080/${endpoint}`, {method})).text();
  const code = `fetch('http://127.0.0.1:8080/${endpoint}',{method:'${method}'}).then(r=>r.text()).then(console.log)`;
  return execFileSync('docker',['compose','exec','-T','model','node','-e',code],{encoding:'utf8'});
};
const request = (method, params, token = 'alpha') => fetch(`${base}/a2a/v1`, {
  method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer a2a-lab-synthetic-${token}` },
  body: JSON.stringify({ jsonrpc: '2.0', id: 'lab-proof', method, params }),
  signal: AbortSignal.timeout(90_000),
});
const stats = async () => JSON.parse(await modelRequest('stats'));
const parseFrames = body => body.trim().split(/\r?\n\r?\n/).filter(Boolean).map(frame => JSON.parse(frame.replace(/^data: ?/, '')));
const send = messageId => ({ message: { messageId, role:'ROLE_USER', parts:[{text:'A2A_LAB_CASE: Gib die synthetische Laborantwort aus.'}] } });
if (process.argv.includes('after-restart')) {
  const saved = JSON.parse(fs.readFileSync(receipt, 'utf8'));
  const task = await (await request('GetTask', {id:saved.task.id})).json();
  assert.deepEqual(task.result, saved.task);
  const replay = await request('SendStreamingMessage', send(saved.messageId));
  const frames = parseFrames(await replay.text());
  assert.equal(frames.length,1);
  assert.deepEqual(frames[0].result.task,saved.task);
  assert.equal((await stats()).calls,saved.calls);
  assert.equal((await (await request('SubscribeToTask',{id:saved.task.id},'beta')).json()).error.code,-32001);
  console.log(JSON.stringify({phase:'after-restart',terminalResultIdentical:true,replayWithoutExecution:true,peerIsolation:true,modelCalls:saved.calls}));
  process.exit(0);
}
const before = await stats();
const messageId = `lab-${crypto.randomUUID()}`;
const response = await request('SendStreamingMessage',send(messageId));
assert.match(response.headers.get('content-type'),/^text\/event-stream/);
const reader = response.body.getReader();
const decoder = new TextDecoder();
let buffer = '';
let task;
let preview = false;
let frameCount = 0;
try {
  while (!preview) {
    const {value,done} = await reader.read();
    assert.equal(done,false,'stream ended before native progress');
    buffer += decoder.decode(value,{stream:true});
    let boundary;
    while ((boundary=buffer.indexOf('\n\n')) >= 0) {
      const frame = JSON.parse(buffer.slice(0,boundary).replace(/^data: ?/,''));
      buffer = buffer.slice(boundary+2);
      frameCount++;
      if (frame.result?.task) task=frame.result.task;
      if (frame.result?.artifactUpdate?.artifact?.parts?.some(p=>p.text?.includes('Labor Fortschritt.'))) preview=true;
      assert.equal(frame.error,undefined);
    }
  }
} finally { await reader.cancel(); }
assert.ok(task?.id);
assert.equal((await stats()).calls-before.calls,1);
assert.equal((await (await request('SubscribeToTask',{id:task.id},'beta')).json()).error.code,-32001);
const reconnect = await request('SubscribeToTask',{id:task.id});
const replay = await request('SendStreamingMessage',send(messageId));
const reconnectBody = reconnect.text();
const replayBody = replay.text();
await modelRequest('release','POST');
for (const body of await Promise.all([reconnectBody,replayBody])) {
  const frames=parseFrames(body);
  assert.equal(frames[0].result.task.id,task.id);
  assert.ok(frames[0].result.task.artifacts.some(a=>a.parts.some(p=>p.text?.includes('Labor Fortschritt.'))));
  assert.ok(frames.some(f=>f.result?.statusUpdate?.status?.state==='TASK_STATE_COMPLETED'));
  assert.ok(frames.some(f=>f.result?.artifactUpdate?.artifact?.parts.some(p=>p.text?.includes('Antwort bestätigt.'))));
}
const terminal = (await (await request('GetTask',{id:task.id})).json()).result;
assert.equal(terminal.status.state,'TASK_STATE_COMPLETED');
assert.equal((await stats()).calls-before.calls,1);
const calls=(await stats()).calls;
fs.writeFileSync(receipt,JSON.stringify({task:terminal,messageId,calls},null,2));
console.log(JSON.stringify({phase:'stream',nativePreview:true,framesBeforeDisconnect:frameCount,reconnect:true,replayWithoutExecution:true,peerIsolation:true,modelCallsDelta:calls-before.calls,terminalState:terminal.status.state}));
