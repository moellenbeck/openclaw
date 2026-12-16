import { createChannelInboundEnvelopeBuilderAsync } from "openclaw/plugin-sdk/channel-inbound";
import { createDeferred } from "openclaw/plugin-sdk/concurrency-runtime";
import type { OpenClawConfig } from "openclaw/plugin-sdk/config-contracts";
import { logError } from "openclaw/plugin-sdk/logging-core";
import { resolveOutboundMediaUrls, type ReplyPayload } from "openclaw/plugin-sdk/reply-payload";
import type { GetReplyOptions } from "openclaw/plugin-sdk/reply-runtime";
import { resolveAgentRoute } from "openclaw/plugin-sdk/routing";
import type { PluginRuntime } from "openclaw/plugin-sdk/runtime-store";
import { receiveA2aFiles } from "./media.js";
import { A2aProtocolError, type A2aFilePart, type A2aMessagePart } from "./protocol.js";
import { deliverA2aQuestion, readA2aQuestionPrompt } from "./question-delivery.js";
import { filterA2aReplyPayload } from "./reply-payload.js";
import type { A2aTaskStore } from "./task-store.js";
import type { ResolvedA2aChannelAccount } from "./types.js";

type QueuedReplyBatch = Parameters<NonNullable<GetReplyOptions["onQueuedFollowupReplyBatch"]>>[0];
type RunCompletion = Exclude<QueuedReplyBatch["completion"], { kind: "progress" }>;
type PartialReply = Parameters<NonNullable<GetReplyOptions["onPartialReply"]>>[0];
type ActiveA2aRun = {
  finals: ReplyPayload[];
  completion?: RunCompletion;
  steered: Array<{
    settle: (completion: RunCompletion) => Promise<void>;
    preview: (payload: PartialReply) => void;
  }>;
};
const activeRuns = new Map<string, ActiveA2aRun>();

type A2aInboundParams = {
  account: ResolvedA2aChannelAccount;
  config: OpenClawConfig;
  channelRuntime: PluginRuntime["channel"];
  events: PluginRuntime["events"];
  publishReplyMedia: (
    payloads: readonly ReplyPayload[],
    agentId: string,
    signal?: AbortSignal,
  ) => Promise<A2aMessagePart[]>;
  store: A2aTaskStore;
  taskId: string;
  contextId: string;
  messageId: string;
  peerName: string;
  text: string;
  files?: readonly A2aFilePart[];
  signal?: AbortSignal;
};

export async function dispatchA2aInbound(params: A2aInboundParams): Promise<void> {
  const controller = new AbortController();
  const signal = params.signal
    ? AbortSignal.any([params.signal, controller.signal])
    : controller.signal;
  const stopped = createDeferred();
  const execution = {
    deferred: false,
    returned: false,
    settled: false,
    retired: false,
    settle: () => {
      execution.settled = true;
      if (execution.returned) {
        release();
        stopped.resolve();
      }
    },
    retire: () => {
      execution.retired = true;
      release();
    },
  };
  const release = params.store.bindCancellation(params.taskId, async () => {
    if (execution.retired) {
      throw new A2aProtocolError(-32002, "Task no longer owns an independent cancellation handle");
    }
    controller.abort(new Error("A2A task cancellation requested"));
    await stopped.promise;
    if (execution.retired) {
      throw new A2aProtocolError(-32002, "Task execution continued under a shared owner");
    }
  });
  try {
    await dispatchA2aInboundRun({ ...params, signal }, execution);
  } finally {
    execution.returned = true;
    if (!execution.deferred || execution.settled) {
      execution.settle();
    }
  }
}

async function dispatchA2aInboundRun(
  params: A2aInboundParams,
  execution: {
    deferred: boolean;
    settle: () => void;
    retire: () => void;
  },
): Promise<void> {
  const reportPersistenceError = (error: unknown) => {
    logError(`A2A task persistence failed: ${String(error)}`);
  };
  if (params.text.trimStart().startsWith("/")) {
    await params.store.reject(
      params.taskId,
      "A2A peers cannot execute slash commands. Send a task in plain text; only users can issue commands.",
    );
    return;
  }
  const route = resolveAgentRoute({
    cfg: params.config,
    channel: "a2a",
    accountId: params.account.accountId,
    peer: { kind: "direct", id: `${params.peerName}:${params.contextId}` },
    parentPeer: { kind: "direct", id: params.peerName },
    dmScope: "per-account-channel-peer",
  });
  const ingress = await params.channelRuntime.inbound.ingress.resolveStable({
    channelId: "a2a",
    accountId: params.account.accountId,
    cfg: params.config,
    identity: { key: "sender", entryIdPrefix: "a2a-entry" },
    subject: { stableId: params.peerName },
    conversation: { kind: "direct", id: params.contextId },
    contextBinding: {
      agentId: route.agentId,
      sessionKey: route.sessionKey,
      messageId: params.messageId,
      inboundEventKind: "user_request",
    },
    dmPolicy: "allowlist",
    allowFrom: Object.keys(params.account.config.peers ?? {}),
  });
  if (ingress.ingress.admission !== "dispatch") {
    await params.store.reject(params.taskId, "A2A peer was blocked by channel ingress policy");
    return;
  }

  const media = await receiveA2aFiles({
    files: params.files ?? [],
    retentionHours: params.config.attachments?.ttlHours,
    account: params.account,
    peerName: params.peerName,
    media: params.channelRuntime.media,
    signal: params.signal,
  });
  const timestamp = Date.now();
  const target = `a2a:${params.peerName}`;
  const buildEnvelope = await createChannelInboundEnvelopeBuilderAsync({
    cfg: params.config,
    route,
  });
  const body = buildEnvelope({
    channel: "A2A",
    from: params.peerName,
    timestamp,
    body: params.text,
  });
  const ctxPayload = params.channelRuntime.inbound.buildContext({
    channel: "a2a",
    accountId: route.accountId ?? params.account.accountId,
    messageId: params.messageId,
    messageIdFull: params.messageId,
    timestamp,
    from: target,
    sender: { id: params.peerName, name: params.peerName },
    conversation: {
      kind: "direct",
      id: params.contextId,
      label: params.peerName,
    },
    route: {
      agentId: route.agentId,
      dmScope: route.dmScope,
      accountId: route.accountId,
      routeSessionKey: route.sessionKey,
      dispatchSessionKey: route.sessionKey,
    },
    reply: { to: target, originatingTo: target },
    message: {
      body,
      bodyForAgent: params.text,
      rawBody: params.text,
      commandBody: params.text,
    },
    channelIngress: ingress,
    media,
    extra: { CommandInterpretationSuppressed: true },
  });

  const settle = async (payloads: readonly ReplyPayload[], completion: RunCompletion) => {
    if (completion.kind !== "completed") {
      await params.store.fail(params.taskId, `Agent run ${completion.kind}`);
      return;
    }
    const text = payloads
      .filter((payload) => filterA2aReplyPayload(payload) !== null)
      .map((payload) => payload.text)
      .filter(Boolean)
      .join("\n\n");
    const files = await params.publishReplyMedia(payloads, route.agentId, params.signal);
    await params.store.complete(params.taskId, text, files);
  };
  const run: ActiveA2aRun = { finals: [], steered: [] };
  const deliverQuestion = (payload: ReplyPayload) =>
    deliverA2aQuestion({
      accountId: params.account.accountId,
      peerName: params.peerName,
      replyToId: params.messageId,
      payload,
      signal: params.signal,
    });
  let completionRetained = false;
  const previewTask = (payload: PartialReply) => {
    if (
      !completionRetained &&
      !params.signal?.aborted &&
      filterA2aReplyPayload(payload) &&
      payload.text !== undefined
    ) {
      params.store.preview(params.taskId, payload.text);
    }
  };
  const publishPreview = (payload: PartialReply) => {
    if (completionRetained || params.signal?.aborted) {
      return;
    }
    previewTask(payload);
    for (const steered of run.steered) {
      steered.preview(payload);
    }
  };
  let stopApprovalEvents: (() => void) | undefined;
  const pendingApprovals = new Set<string>();
  const stopObservingApprovals = () => {
    stopApprovalEvents?.();
    stopApprovalEvents = undefined;
    pendingApprovals.clear();
    params.signal?.removeEventListener("abort", stopObservingApprovals);
  };
  const observeApprovals = (runId: string) => {
    stopObservingApprovals();
    if (completionRetained || params.signal?.aborted) {
      return;
    }
    params.signal?.addEventListener("abort", stopObservingApprovals, { once: true });
    stopApprovalEvents = params.events.onAgentEvent((event) => {
      if (event.runId !== runId || event.stream !== "lifecycle") {
        return;
      }
      const { phase, approvalId } = event.data;
      if (typeof approvalId !== "string" || !approvalId) {
        return;
      }
      if (phase === "waiting-approval") {
        pendingApprovals.add(approvalId);
      } else if (phase === "approval-resolved" && pendingApprovals.delete(approvalId)) {
        params.store.resume(params.taskId, approvalId);
      } else {
        return;
      }
      const pendingId = pendingApprovals.values().next().value;
      if (pendingId) {
        params.store.interrupt(
          params.taskId,
          "TASK_STATE_AUTH_REQUIRED",
          "An operator must resolve the pending command approval in OpenClaw. A2A replies cannot grant approval.",
          pendingId,
        );
      }
    });
  };
  const finishRun = async (completion: RunCompletion) => {
    stopObservingApprovals();
    if (activeRuns.get(route.sessionKey) === run) {
      activeRuns.delete(route.sessionKey);
    }
    run.completion = completion;
    await Promise.all(run.steered.map((steered) => steered.settle(completion)));
  };
  const deliverQueuedReply: NonNullable<GetReplyOptions["onQueuedFollowupReplyBatch"]> = async (
    batch,
  ) => {
    if (batch.completion.kind === "progress") {
      for (const payload of batch.payloads) {
        if (readA2aQuestionPrompt(payload)) {
          await deliverQuestion(payload);
        }
      }
    } else {
      run.finals.push(...batch.payloads);
      await settle(run.finals, batch.completion);
      await finishRun(batch.completion);
    }
  };
  deliverQueuedReply.onPartialReply = publishPreview;
  deliverQueuedReply.ownsCompletion = (channel) => channel === "a2a";
  deliverQueuedReply.onYielded = () => {
    stopObservingApprovals();
    completionRetained = true;
    execution.deferred = true;
    execution.retire();
    if (activeRuns.get(route.sessionKey) === run) {
      activeRuns.delete(route.sessionKey);
    }
  };

  const activeRun = activeRuns.get(route.sessionKey);
  if (!activeRun) {
    activeRuns.set(route.sessionKey, run);
  }
  let queuedAsFollowup = false;
  let runStarted = false;
  let runFailed = false;
  let runCompleted = false;
  try {
    params.signal?.throwIfAborted();
    const dispatch = await params.channelRuntime.inbound.dispatch({
      cfg: params.config,
      channel: "a2a",
      accountId: params.account.accountId,
      route: { agentId: route.agentId, dmScope: route.dmScope, sessionKey: route.sessionKey },
      ctxPayload,
      delivery: {
        deliver: async (payload, info) => {
          if (readA2aQuestionPrompt(payload) && !completionRetained) {
            await deliverQuestion(payload);
            return;
          }
          if (info.kind === "final" && !completionRetained) {
            run.finals.push(payload);
          } else if (
            info.kind === "block" &&
            !completionRetained &&
            filterA2aReplyPayload(payload) &&
            resolveOutboundMediaUrls(payload).length
          ) {
            run.finals.push(payload);
          }
        },
        onError: (error) => {
          if (completionRetained) {
            return;
          }
          runFailed = true;
          void params.store.fail(params.taskId, error).catch(reportPersistenceError);
        },
      },
      replyOptions: {
        abortSignal: params.signal,
        turnAdoptionLifecycle: {
          abortSignal: params.signal,
          ownerKey: params.taskId,
          onAdopted: () => undefined,
          onSettled: execution.settle,
          onCancellationRetired: execution.retire,
        },
        sourceReplyDeliveryMode: "automatic",
        onPartialReply: publishPreview,
        onQueuedFollowupReplyBatch: deliverQueuedReply,
        onPreparedAgentRunStart: ({ runId }) => {
          observeApprovals(runId);
          runStarted = true;
          activeRuns.set(route.sessionKey, run);
        },
        onAgentRunTerminalOutcome: (outcome) => {
          if (completionRetained) {
            return;
          }
          if (outcome === "completed") {
            runCompleted = true;
          } else if (outcome === "failed") {
            runFailed = true;
            void params.store.fail(params.taskId, "Agent run failed").catch(reportPersistenceError);
          }
        },
      },
      replyPipeline: {},
    });
    if (completionRetained) {
      return;
    }
    if (dispatch.admission.kind !== "dispatch") {
      await params.store.reject(
        params.taskId,
        `A2A channel declined the turn: ${dispatch.admission.kind}`,
      );
    } else if (!dispatch.dispatched) {
      await params.store.fail(
        params.taskId,
        "A2A channel accepted the turn without dispatching it",
      );
    } else if (dispatch.dispatchResult.deferredToActiveRun === "steer" && activeRun) {
      execution.retire();
      const from = activeRun.finals.length;
      const settleSteered = (completion: RunCompletion) =>
        settle(activeRun.finals.slice(from), completion);
      if (activeRun.completion) {
        await settleSteered(activeRun.completion);
      } else {
        activeRun.steered.push({ settle: settleSteered, preview: previewTask });
      }
    } else if (dispatch.dispatchResult.deferredToActiveRun === "followup") {
      queuedAsFollowup = true;
      execution.deferred = true;
      if (!runStarted && activeRuns.get(route.sessionKey) === run) {
        activeRuns.delete(route.sessionKey);
      }
    } else if (!dispatch.dispatchResult.deferredToActiveRun) {
      await settle(
        run.finals,
        runFailed ? { kind: "failed", error: "Agent run failed" } : { kind: "completed" },
      );
    }
  } catch (error) {
    if (!completionRetained) {
      runFailed = true;
      throw error;
    }
  } finally {
    if (!queuedAsFollowup && !completionRetained) {
      await finishRun(
        runFailed
          ? { kind: "failed", error: "Agent run failed" }
          : runCompleted
            ? { kind: "completed" }
            : { kind: "aborted" },
      );
    }
  }
}
