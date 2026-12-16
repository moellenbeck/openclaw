import { rawCase } from "./raw-model-case.mjs";
import { sourceCase } from "./source-model-case.mjs";
import http from 'node:http';
let calls = 0;
let lastAuthToolNames = [];
let approvalObservation;
let fileImageInputs = 0;
const pending = new Map();
const advances = new Map();
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://fixture');
  if (req.method === 'GET' && url.pathname === '/stats') {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ calls, pending: [...pending.keys()], lastAuthToolNames, approvalObservation, fileImageInputs })); return;
  }
  if (req.method === 'POST' && url.pathname === '/advance') {
    for (const advance of advances.values()) advance();
    res.end('advanced'); return;
  }
  if (req.method === 'POST' && url.pathname === '/release') {
    for (const release of [...pending.values()]) release();
    res.end('released'); return;
  }
  if (req.method !== 'POST' || url.pathname !== '/v1/chat/completions') {
    res.writeHead(404); res.end(); return;
  }
  let body = '';
  for await (const chunk of req) body += chunk;
  const request = JSON.parse(body);
  const call = ++calls;
  const chunk = (delta, finish_reason = null) => ({
    id: `chatcmpl-lab-${call}`, object: 'chat.completion.chunk', created: 1,
    model: request.model, choices: [{ index: 0, delta, finish_reason }],
  });
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
  if (sourceCase(request, res, chunk, call)) return;
  if (rawCase(request, res, chunk)) return;
  const imageInputs = request.messages.filter(message => message.role === 'user').flatMap(message => Array.isArray(message.content) ? message.content : []).filter(part => part.type === 'image_url');
  if (imageInputs.length) {
    fileImageInputs++;
    res.write(`data: ${JSON.stringify(chunk({ role: 'assistant', content: 'FILE_COMPLETED\nMEDIA:/lab/workspace/a2a-output.bin' }, 'stop'))}\n\n`);
    res.end('data: [DONE]\n\n'); return;
  }
  const fileSendStart = request.messages.findLastIndex(message => message.role === 'user' && JSON.stringify(message.content).includes('A2A_FILE_SEND_E2E'));
  if (fileSendStart >= 0) {
    const result = request.messages.slice(fileSendStart).find(message => message.role === 'tool');
    if (result) {
      const valid = JSON.stringify(result.content).includes('FILE_REMOTE_COMPLETED');
      res.write(`data: ${JSON.stringify(chunk({ role: 'assistant', content: valid ? 'FILE_SEND_COMPLETED' : 'FILE_SEND_RESULT_MISSING' }, 'stop'))}\n\n`);
    } else {
      const args = { action: 'send', channel: 'a2a', target: 'remote', message: 'FILE_SEND', media: '/lab/workspace/a2a-output.bin' };
      res.write(`data: ${JSON.stringify(chunk({ role: 'assistant', tool_calls: [{ index: 0, id: `file-send-${call}`, type: 'function', function: { name: 'message', arguments: JSON.stringify(args) } }] }, 'tool_calls'))}\n\n`);
    }
    res.end('data: [DONE]\n\n'); return;
  }
  const approvalStart = request.messages.findLastIndex(message => message.role === 'user' &&
    JSON.stringify(message.content).includes('A2A_EXEC_APPROVAL_E2E'));
  if (approvalStart >= 0) {
    approvalObservation ??= {};
    approvalObservation.tools = request.tools?.map(tool => tool.function?.name);
    const turn = request.messages.slice(approvalStart);
    const result = turn.find(message => message.role === 'tool');
    if (result) {
      const output = typeof result.content === 'string' ? result.content : result.content.filter(part => part.type === 'text').map(part => part.text).join('\n');
      approvalObservation.result = { length: output.length, matches: ['denied', 'approval', 'not found', 'not available', 'unknown', 'Invalid', 'security', 'sandbox', 'host', 'unsupported', 'gateway', 'permission', 'request failed', 'disabled', 'required'].filter(word => output.toLowerCase().includes(word.toLowerCase())) };
      const final = output.trim() === 'A2A_APPROVAL_EFFECT' ? 'APPROVAL_EXECUTED' : /denied|deny|rejected/i.test(output) ? 'APPROVAL_DENIED' : 'APPROVAL_RESULT_MISSING';
      res.write(`data: ${JSON.stringify(chunk({ role: 'assistant', content: final }, 'stop'))}\n\n`);
    } else {
      const direct = request.tools?.some(tool => tool.function?.name === 'exec');
      const args = { command: '/usr/bin/printf A2A_APPROVAL_EFFECT', host: 'gateway', ask: 'always' };
      res.write(`data: ${JSON.stringify(chunk({ role: 'assistant', tool_calls: [{ index: 0, id: `exec-approval-${call}`, type: 'function', function: { name: direct ? 'exec' : 'dispatch_action', arguments: JSON.stringify(direct ? args : { id: 'exec', args }) } }] }, 'tool_calls'))}\n\n`);
    }
    res.end('data: [DONE]\n\n'); return;
  }
  const authStart = request.messages.findLastIndex(message => message.role === 'user' &&
    JSON.stringify(message.content).includes('A2A_AUTH_E2E'));
  if (authStart >= 0) {
    lastAuthToolNames = request.tools?.map(tool => tool.function?.name).filter(Boolean) ?? [];
    const directSecretTool = request.tools?.some(tool => tool.function?.name === 'secrets');
    if (!directSecretTool && !request.tools?.some(tool => tool.function?.name === 'dispatch_action')) {
      res.write(`data: ${JSON.stringify(chunk({ role: 'assistant', content: 'AUTH_TOOL_UNAVAILABLE' }, 'stop'))}\n\n`);
      res.end('data: [DONE]\n\n'); return;
    }
    const turn = request.messages.slice(authStart);
    const secretCalls = new Set(turn.flatMap(message => message.tool_calls ?? []).filter(tool => ['secrets', 'dispatch_action'].includes(tool.function?.name)).map(tool => tool.id));
    const result = turn.find(message => message.role === 'tool' && secretCalls.has(message.tool_call_id));
    if (result) {
      const valid = JSON.stringify(result.content).includes('stored');
      res.write(`data: ${JSON.stringify(chunk({ role: 'assistant', content: valid ? 'AUTH_COMPLETED: credential stored by trusted operator' : 'AUTH_RESULT_MISSING' }, 'stop'))}\n\n`);
    } else {
      const args = { action: 'request', name: 'A2A_LAB_SYNTHETIC_KEY', reason: 'Isolated A2A credential lifecycle proof', timeoutSeconds: 120 };
      res.write(`data: ${JSON.stringify(chunk({ role: 'assistant', tool_calls: [{ index: 0, id: `secret-${call}`, type: 'function', function: { name: directSecretTool ? 'secrets' : 'dispatch_action', arguments: JSON.stringify(directSecretTool ? args : { id: 'secrets', args }) } }] }, 'tool_calls'))}\n\n`);
    }
    res.end('data: [DONE]\n\n'); return;
  }
  const questionCase = request.messages.some(message => message.role === 'user' &&
    JSON.stringify(message.content).includes('A2A_QUESTION_E2E'));
  if (questionCase) {
    const start = request.messages.findLastIndex(message => message.role === 'user' && JSON.stringify(message.content).includes('A2A_QUESTION_E2E'));
    const turn = request.messages.slice(start);
    const questionCalls = new Set(turn.flatMap(message => message.tool_calls ?? []).filter(tool => tool.function?.name === 'ask_user').map(tool => tool.id));
    const results = turn.filter(message => message.role === 'tool' && questionCalls.has(message.tool_call_id));
    if (results.length < 2) {
      const available = request.tools?.some(tool => tool.function?.name === 'ask_user');
      if (!available) {
        res.write(`data: ${JSON.stringify(chunk({ role: 'assistant', content: 'ASK_USER_UNAVAILABLE' }, 'stop'))}\n\n`);
      } else {
        const questions = results.length === 0 ? [
          { id: 'region', header: 'Region', question: 'Choose a region', options: [{ label: 'EU' }, { label: 'US' }] },
          { id: 'name', header: 'Name', question: 'Choose a name', options: [{ label: 'Demo' }, { label: 'Sample' }] },
        ] : [{ id: 'confirm', header: 'Confirm', question: 'Confirm this configuration', options: [{ label: 'Yes' }, { label: 'No' }] }];
        res.write(`data: ${JSON.stringify(chunk({ role: 'assistant', tool_calls: [{ index: 0, id: `question-${call}`, type: 'function', function: { name: 'ask_user', arguments: JSON.stringify({ questions, timeoutSeconds: 120 }) } }] }, 'tool_calls'))}\n\n`);
      }
    } else {
      const serialized = JSON.stringify(results.map(message => message.content));
      const valid = serialized.includes('EU') && serialized.includes('Demo') && serialized.includes('Yes') && serialized.includes('answered');
      res.write(`data: ${JSON.stringify(chunk({ role: 'assistant', content: valid ? 'QUESTIONS_COMPLETED: EU Demo Yes' : 'QUESTION_ANSWERS_MISSING' }, 'stop'))}\n\n`);
    }
    res.end('data: [DONE]\n\n'); return;
  }
  const outboundCase = request.messages.some(message => message.role === 'user' &&
    JSON.stringify(message.content).includes('A2A_OUTBOUND_E2E'));
  const outboundQuestionStart = request.messages.findLastIndex(message => message.role === 'user' &&
    JSON.stringify(message.content).includes('A2A_OUTBOUND_QUESTION_E2E'));
  if (outboundQuestionStart >= 0) {
    const results = request.messages.slice(outboundQuestionStart).filter(message => message.role === 'tool');
    let args;
    if (results.length === 0) {
      args = { action: 'send', channel: 'a2a', target: 'remote', message: 'REMOTE_QUESTION' };
    } else if (results.length === 1) {
      const content = results[0].content;
      const text = typeof content === 'string' ? content : content.filter(part => part.type === 'text').map(part => part.text).join('\n');
      const payload = JSON.parse(text);
      const next = payload.a2a?.nextAction;
      if (next?.action === 'send' && next.replyTo) args = { ...next, target: next.to, message: 'EU' };
    }
    if (args) {
      res.write(`data: ${JSON.stringify(chunk({ role: 'assistant', tool_calls: [{ index: 0, id: `outbound-question-${call}`, type: 'function', function: { name: 'message', arguments: JSON.stringify(args) } }] }, 'tool_calls'))}\n\n`);
    } else {
      const valid = results.length === 2 && JSON.stringify(results[1].content).includes('Synthetic remote continued in EU');
      res.write(`data: ${JSON.stringify(chunk({ role: 'assistant', content: valid ? 'OUTBOUND_QUESTION_COMPLETED' : 'OUTBOUND_QUESTION_RESULT_MISSING' }, 'stop'))}\n\n`);
    }
    res.end('data: [DONE]\n\n'); return;
  }
  if (outboundCase) {
    const result = request.messages.findLast(message => message.role === 'tool');
    if (result) {
      const crashCase = request.messages.some(message => message.role === 'user' &&
        JSON.stringify(message.content).includes('A2A_CRASH_E2E'));
      if (crashCase) {
        res.write(`data: ${JSON.stringify(chunk({ role: 'assistant', content: 'Tool effect recorded; waiting for crash.' }))}\n\n`);
        await new Promise(resolve => {
          pending.set(call, resolve);
          res.once('close', resolve);
        });
        pending.delete(call);
        if (!res.destroyed) res.end('data: [DONE]\n\n');
        return;
      }
      const text = JSON.stringify(result.content);
      const final = text.includes('Synthetic remote answer')
        ? 'TOOL_COMPLETED: Synthetic remote answer'
        : text.includes('Synthetic remote inference failure')
          ? 'TOOL_FAILED: Synthetic remote inference failure'
          : 'TOOL_RESULT_MISSING';
      res.write(`data: ${JSON.stringify(chunk({ role: 'assistant', content: final }))}\n\n`);
      res.write(`data: ${JSON.stringify(chunk({}, 'stop'))}\n\n`);
    } else {
      const fail = request.messages.some(message => message.role === 'user' &&
        JSON.stringify(message.content).includes('REMOTE_FAIL'));
      const args = { action: 'send', channel: 'a2a', target: 'remote', message: fail ? 'REMOTE_FAIL' : 'REMOTE_SUCCESS' };
      res.write(`data: ${JSON.stringify(chunk({ role: 'assistant', tool_calls: [{
        index: 0, id: `tool-${call}`, type: 'function', function: { name: 'message', arguments: JSON.stringify(args) },
      }] }))}\n\n`);
      res.write(`data: ${JSON.stringify(chunk({}, 'tool_calls'))}\n\n`);
    }
    res.end('data: [DONE]\n\n'); return;
  }
  res.write(`data: ${JSON.stringify(chunk({ role: 'assistant', content: 'Labor Fortschritt. ' }))}\n\n`);
  advances.set(call, () => { if (!res.destroyed) res.write(`data: ${JSON.stringify(chunk({ content: 'Neuer Fortschritt. ' }))}\n\n`); });
  await new Promise(resolve => {
    pending.set(call, resolve);
    res.once('close', resolve);
  });
  pending.delete(call);
  advances.delete(call);
  if (!res.destroyed) {
    res.write(`data: ${JSON.stringify(chunk({ content: 'Antwort bestätigt.' }))}\n\n`);
    res.write(`data: ${JSON.stringify(chunk({}, 'stop'))}\n\n`);
    res.end('data: [DONE]\n\n');
  }
});
server.listen(8080, '0.0.0.0');
