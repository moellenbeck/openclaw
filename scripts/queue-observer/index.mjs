import { onDiagnosticEvent } from 'openclaw/plugin-sdk/diagnostic-runtime';

export default {
  id: 'a2a-lab-queue-observer',
  name: 'A2A lab queue observer',
  register(api) {
    const queued = [];
    let dispose;
    api.registerService({
      id: 'a2a-lab-queue-observer',
      start() {
        dispose = onDiagnosticEvent(event => {
          if (!['message.queued', 'message.dispatch.completed'].includes(event.type) || event.channel !== 'a2a') return;
          queued.push({ type: event.type, source: event.source, sessionKey: event.sessionKey, ts: event.ts, outcome: event.outcome, reason: event.reason });
          if (queued.length > 128) queued.shift();
        });
      },
      stop() { dispose?.(); queued.length = 0; },
    });
    api.registerHttpRoute({
      path: '/a2a-lab/queue-observations', auth: 'plugin',
      handler(request, response) {
        if (request.headers.authorization !== 'Bearer a2a-lab-synthetic-observer') {
          response.writeHead(401); response.end(); return true;
        }
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ queued }));
        return true;
      },
    });
  },
};
