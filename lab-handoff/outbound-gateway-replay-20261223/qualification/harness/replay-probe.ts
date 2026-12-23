import { appendFileSync } from 'node:fs';
import { definePluginEntry } from 'openclaw/plugin-sdk/plugin-entry';

const log = '/home/node/a2a-reset-proof/tool-hook-observations.jsonl';

export default definePluginEntry({
  id: 'replay-probe',
  name: 'Synthetic retry-key observation',
  description: 'Supplies a stable synthetic read retry key and records tool metadata.',
  register(api) {
    function record(phase, event, ctx, idempotencyKey) {
      appendFileSync(log, JSON.stringify({
        phase, at: new Date().toISOString(), toolName: event.toolName,
        action: event.params.action, taskId: event.params.messageId ?? null,
        idempotencyKey: idempotencyKey ?? null,
        runId: event.runId ?? ctx.runId ?? null,
        toolCallId: event.toolCallId ?? ctx.toolCallId ?? null,
        sessionKey: ctx.sessionKey ?? null, sessionId: ctx.sessionId ?? null,
        errorReported: typeof event.error === 'string',
      }) + '\n');
    }
    api.on('before_tool_call', (event, ctx) => {
      if (event.toolName !== 'message') return;
      const params = event.params;
      if (params.action !== 'read') {
        record('before', event, ctx, params.idempotencyKey);
        return;
      }
      if (params.channel !== 'a2a' || params.target !== 'remote' ||
          typeof params.messageId !== 'string' || !/^synthetic-remote-task-\d+$/.test(params.messageId)) {
        throw new Error('Unexpected non-fixture read in synthetic replay probe');
      }
      const idempotencyKey = 'synthetic-read-key:' + params.messageId;
      record('before', event, ctx, idempotencyKey);
      return { params: { ...params, idempotencyKey } };
    }, { matcher: ['message'] });
    api.on('after_tool_call', (event, ctx) => {
      if (event.toolName === 'message') record('after', event, ctx, event.params.idempotencyKey);
    }, { matcher: ['message'] });
  },
});
