import './portable-context.mjs';
export async function observedQueuedContext(contextId) {
  const response = await fetch(`${process.env.A2A_LAB_BASE}/a2a-lab/queue-observations`, {
    headers: { authorization: 'Bearer a2a-lab-synthetic-observer' },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`Queue observer unavailable: ${response.status}`);
  const { queued } = await response.json();
  return queued.some(event => event.sessionKey?.endsWith(`:${contextId}`) && event.type === 'message.dispatch.completed' && event.outcome === 'completed');
}

export async function observedSteeredContext(contextId) {
  const response = await fetch(`${process.env.A2A_LAB_BASE}/a2a-lab/queue-observations`, {
    headers: { authorization: 'Bearer a2a-lab-synthetic-observer' },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`Queue observer unavailable: ${response.status}`);
  const { queued } = await response.json();
  return queued.some(event => event.sessionKey?.endsWith(`:${contextId}`) && event.type === 'message.queued' && event.source === 'followup-queue-steer');
}
