import { setTimeout as delay } from "node:timers/promises";
import {
  a2aTaskOutcome,
  getA2aRemoteTask,
  type A2aPeerRequest,
  type A2aRemoteTask,
} from "./outbound.js";

export async function followA2aTask(params: A2aPeerRequest, initial: A2aRemoteTask) {
  let task = initial;
  const timeout = AbortSignal.timeout(30_000);
  const abortSignal = params.abortSignal ? AbortSignal.any([timeout, params.abortSignal]) : timeout;
  try {
    while (a2aTaskOutcome(task) === "pending") {
      task = await getA2aRemoteTask({ ...params, taskId: task.id, abortSignal });
      if (a2aTaskOutcome(task) === "pending") {
        await delay(2_500, undefined, { signal: abortSignal });
      }
    }
    const outcome = a2aTaskOutcome(task);
    return {
      task,
      outcome,
      tracking: "settled",
      ...(outcome === "input_required"
        ? { nextAction: { action: "send", channel: "a2a", to: params.to, replyTo: task.id } }
        : outcome === "auth_required"
          ? { nextAction: { action: "read", channel: "a2a", to: params.to, messageId: task.id } }
          : {}),
    };
  } catch {
    return {
      task,
      outcome: a2aTaskOutcome(task),
      tracking: "interrupted",
      nextAction: { action: "read", channel: "a2a", to: params.to, messageId: task.id },
    };
  }
}
