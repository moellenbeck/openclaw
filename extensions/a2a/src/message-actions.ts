import { setTimeout as delay } from "node:timers/promises";
import { jsonResult, readStringParam } from "openclaw/plugin-sdk/channel-actions";
import type { ChannelMessageActionAdapter } from "openclaw/plugin-sdk/channel-contract";
import { resolveA2aChannelAccount } from "./accounts.js";
import {
  a2aTaskOutcome,
  getA2aRemoteTask,
  sendA2aChannelText,
  type A2aPeerRequest,
  type A2aRemoteTask,
} from "./outbound.js";

async function followTask(params: A2aPeerRequest, initial: A2aRemoteTask) {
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

export const a2aMessageActions: ChannelMessageActionAdapter = {
  describeMessageTool: ({ cfg, accountId }) => {
    const account = resolveA2aChannelAccount({ cfg, accountId });
    return account.enabled && Object.values(account.config.peers ?? {}).some((peer) => peer.url)
      ? { actions: ["send", "read"] }
      : null;
  },
  supportsAction: ({ action }) => action === "send" || action === "read",
  handleAction: async ({
    action,
    cfg,
    accountId,
    params,
    abortSignal,
    assertDirectAdapterHandoff,
    dryRun,
    mediaAccess,
    mediaLocalRoots,
    mediaReadFile,
  }) => {
    const to = readStringParam(params, "to", { required: true });
    const request = { cfg, accountId, to, abortSignal, assertDirectAdapterHandoff };
    if (dryRun) {
      return jsonResult({ ok: true, dryRun: true, to, action });
    }
    if (action === "send") {
      const mediaUrls = [
        readStringParam(params, "media"),
        ...(Array.isArray(params.mediaUrls) ? params.mediaUrls : []),
      ].filter((value): value is string => typeof value === "string" && Boolean(value.trim()));
      if (Array.isArray(params.attachments) && params.attachments.length) {
        throw new Error("A2A file sends use media or mediaUrls");
      }
      const sendParams = {
        ...request,
        text: readStringParam(params, "message", { required: !mediaUrls.length }) ?? "",
        taskId: readStringParam(params, "replyTo"),
      };
      const result = mediaUrls.length
        ? await (
            await import("./outbound-files.js")
          ).sendA2aChannelFiles({
            ...sendParams,
            mediaUrls,
            mediaAccess,
            mediaLocalRoots,
            mediaReadFile,
          })
        : await sendA2aChannelText(sendParams);
      return jsonResult({
        ok: true,
        ...result,
        a2a: result.a2a.task ? await followTask(request, result.a2a.task) : result.a2a,
      });
    }
    if (action === "read") {
      const taskId = readStringParam(params, "messageId", { required: true });
      const task = await getA2aRemoteTask({ ...request, taskId });
      return jsonResult({ to, messageId: task.id, a2a: await followTask(request, task) });
    }
    throw new Error(`Action ${action} not supported for A2A`);
  },
};
