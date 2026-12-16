import { jsonResult, readStringParam } from "openclaw/plugin-sdk/channel-actions";
import type { ChannelMessageActionContext } from "openclaw/plugin-sdk/channel-contract";
import { captureChannelReadAuthority } from "openclaw/plugin-sdk/fetch-runtime";
import { followA2aTask } from "./outbound-follow.js";
import { getA2aRemoteTask, admitA2aTask } from "./outbound.js";

export async function handleA2aTaskAction(ctx: ChannelMessageActionContext) {
  if (ctx.action !== "read") {
    throw new Error(`Action ${ctx.action} not supported for A2A`);
  }
  const to = readStringParam(ctx.params, "to", { required: true });
  const taskId = readStringParam(ctx.params, "messageId", { required: true, trim: false });
  const authority = captureChannelReadAuthority();
  const source = ctx.messageActionSource;
  const request = {
    cfg: ctx.cfg,
    accountId: ctx.accountId,
    to,
    abortSignal: ctx.abortSignal,
    receiptSource:
      authority && source
        ? JSON.stringify([
            source.agentId,
            source.sessionKey,
            source.sessionId,
            source.sessionLifecycleRevision ?? null,
          ])
        : undefined,
    directOperator: ctx.conversationReadOrigin === "direct-operator",
    assertDirectAdapterHandoff: () => {
      authority?.();
      ctx.assertDirectAdapterHandoff?.();
    },
  };
  if (ctx.dryRun) {
    const admission = admitA2aTask(request, taskId);
    admission.release();
    return jsonResult({ to, messageId: taskId, dryRun: true });
  }
  const task = await getA2aRemoteTask({ ...request, taskId });
  return jsonResult({ to, messageId: task.id, a2a: await followA2aTask(request, task) });
}
