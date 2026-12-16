// Imported by the synthetic model fixture only inside the isolated lab.
export function sourceCase(request, res, chunk, call) {
  const start = request.messages.findLastIndex(message => message.role === 'user' && JSON.stringify(message.content).includes('A2A_SOURCE_E2E '));
  if (start < 0) return false;
  const content = request.messages[start].content;
  const text = typeof content === 'string' ? content : content.filter(part => part.type === 'text').map(part => part.text).join('\n');
  const match = text.match(/A2A_SOURCE_E2E ([A-Za-z0-9_-]+)/);
  const test = JSON.parse(Buffer.from(match[1], 'base64url').toString());
  const results = request.messages.slice(start).filter(message => message.role === 'tool');
  const parse = result => {
    const content = result.content;
    const text = typeof content === 'string' ? content : content.filter(part => part.type === 'text').map(part => part.text).join('\n');
    try { return JSON.parse(text); } catch { return { error: text }; }
  };
  let args;
  if (!results.length) args = test.case === 'send'
    ? { action: 'send', channel: 'a2a', target: 'remote', message: 'REMOTE_SUCCESS' }
    : { action: test.case === 'continue' ? 'send' : 'read', channel: 'a2a', target: 'remote', ...(test.case === 'continue' ? { replyTo: test.taskId, message: 'EU' } : { messageId: test.taskId }), ...(test.forged ?? {}) };
  else if (test.case === 'send' && results.length === 1) {
    const taskId = parse(results[0]).a2a?.task?.id;
    if (taskId) args = { action: 'read', channel: 'a2a', target: 'remote', messageId: taskId };
  }
  if (args) res.write(`data: ${JSON.stringify(chunk({ role: 'assistant', tool_calls: [{ index: 0, id: `source-${call}`, type: 'function', function: { name: 'message', arguments: JSON.stringify(args) } }] }, 'tool_calls'))}\n\n`);
  else {
    const last = parse(results.at(-1));
    const serialized = JSON.stringify(last);
    const summary = { case: test.case, toolCalls: results.length, taskId: last.a2a?.task?.id ?? parse(results[0]).a2a?.task?.id, allowed: serialized.includes('Synthetic remote answer'), denied: /receipt|exact agent\/session|not allowed|denied/i.test(serialized), error: last.error ?? last.message };
    res.write(`data: ${JSON.stringify(chunk({ role: 'assistant', content: `SOURCE_E2E_RESULT ${JSON.stringify(summary)}` }, 'stop'))}\n\n`);
  }
  res.end('data: [DONE]\n\n'); return true;
}
