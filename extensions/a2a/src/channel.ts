import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { listAgentIds, resolveAgentConfig } from "openclaw/plugin-sdk/agent-scope-runtime";
import type { ChannelStatusIssue } from "openclaw/plugin-sdk/channel-contract";
import {
  buildChannelOutboundSessionRoute,
  createChatChannelPlugin,
  type ChannelPlugin,
} from "openclaw/plugin-sdk/channel-core";
import {
  createMessageReceiptFromOutboundResults,
  defineChannelMessageAdapter,
  waitUntilAbort,
  type ChannelMessageSendTextContext,
  type ChannelMessageSendMediaContext,
  type ChannelMessageSendPayloadContext,
} from "openclaw/plugin-sdk/channel-outbound";
import { isTrustedProxyAddress } from "openclaw/plugin-sdk/core";
import { channelReadyPatch, channelStoppedPatch } from "openclaw/plugin-sdk/gateway-runtime";
import { sendJsonNoStore as writeJsonResponse } from "openclaw/plugin-sdk/http-response-runtime";
import { buildHostedOutboundMediaResponseHeaders } from "openclaw/plugin-sdk/outbound-media";
import { resolveOutboundMediaUrls } from "openclaw/plugin-sdk/reply-payload";
import type { PluginRuntime } from "openclaw/plugin-sdk/runtime-store";
import {
  createComputedAccountStatusAdapter,
  createDefaultChannelRuntimeState,
  readAccountStatusSnapshot,
  resolveEnabledConfiguredAccountId,
} from "openclaw/plugin-sdk/status-helpers";
import { filterStringEntries, isRecord } from "openclaw/plugin-sdk/string-coerce-runtime";
import { boundedJsonUtf8Bytes } from "openclaw/plugin-sdk/text-utility-runtime";
import {
  isRequestBodyLimitError,
  readRequestBodyWithLimit,
  registerPluginHttpRoute,
} from "openclaw/plugin-sdk/webhook-ingress";
import {
  runDetachedWebhookWork,
  sendHttpRequestRejection,
} from "openclaw/plugin-sdk/webhook-request-guards";
import { DEFAULT_ACCOUNT_ID } from "./accounts.js";
import { A2A_CHANNEL_ID, a2aChannelSetupPlugin } from "./channel-base.js";
import { openA2aFileStore, publishA2aReplyFiles, readA2aFile } from "./file-store.js";
import { dispatchA2aInbound } from "./inbound.js";
import { a2aMessageActions } from "./message-actions.js";
import { followA2aTask } from "./outbound-follow.js";
import { sendA2aChannelText } from "./outbound.js";
import {
  A2aProtocolError,
  A2aListTasksParamsSchema,
  A2aRpcRequestSchema,
  A2aPushConfigSchema,
  A2aPushRequestSchema,
  A2aSendMessageParamsSchema,
  A2aTaskRequestParamsSchema,
  extractA2aMessageText,
  extractA2aMessageFiles,
  assertA2aFileRetention,
  resolveA2aRpcMethod,
} from "./protocol.js";
import { A2aPushNotifications, openA2aPushStore } from "./push.js";
import {
  bindA2aQuestionTaskStore,
  deliverA2aQuestion,
  readA2aQuestionPrompt,
} from "./question-delivery.js";
import { filterA2aReplyPayload } from "./reply-payload.js";
import { getA2aChannelRuntime } from "./runtime.js";
import { clearA2aTaskReadReceipts } from "./task-receipts.js";
import { A2aTaskStore, isTerminalTask, openTerminalStore, openActiveStore } from "./task-store.js";
import { streamA2aTask } from "./task-stream.js";
import type { A2aChannelConfig, ResolvedA2aChannelAccount } from "./types.js";

const MAX_REQUEST_BODY_BYTES = 1024 * 1024;
const MAX_RESPONSE_BODY_BYTES = 1024 * 1024;
const MAX_BATCH_REQUESTS = 30;
const DEFAULT_REPLY_TIMEOUT_MS = 120_000;
const DEFAULT_RATE_LIMIT_PER_MINUTE = 30;
const RATE_LIMIT_WINDOW_MS = 60_000;

type A2aRpcIdentifier = string | number | null;

type A2aRpcResponse =
  | { jsonrpc: "2.0"; id: A2aRpcIdentifier; result: unknown }
  | { jsonrpc: "2.0"; id: A2aRpcIdentifier; error: { code: number; message: string } };

function createRpcError(id: A2aRpcIdentifier, code: number, message: string): A2aRpcResponse {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

function writeRpcResponse(
  response: ServerResponse,
  value: A2aRpcResponse | A2aRpcResponse[],
): void {
  const measured = boundedJsonUtf8Bytes(value, MAX_RESPONSE_BODY_BYTES);
  if (measured.complete) {
    writeJsonResponse(response, 200, value);
    return;
  }
  const errorMessage = "A2A response exceeds the 1 MiB limit";
  const bounded = Array.isArray(value)
    ? value.map((entry) => createRpcError(entry.id, -32000, errorMessage))
    : createRpcError(value.id, -32000, errorMessage);
  const fallback = boundedJsonUtf8Bytes(bounded, MAX_RESPONSE_BODY_BYTES).complete
    ? bounded
    : Array.isArray(bounded)
      ? bounded.map(() => createRpcError(null, -32000, errorMessage))
      : createRpcError(null, -32000, errorMessage);
  writeJsonResponse(response, 200, fallback);
}

function resolvePeerName(request: IncomingMessage, config: A2aChannelConfig): string | undefined {
  const authorization = request.headers.authorization;
  const token = authorization?.match(/^Bearer\s+([^\s]+)$/i)?.[1];
  if (!token) {
    return undefined;
  }
  const presentedDigest = createHash("sha256").update(token).digest();
  for (const [peerName, peer] of Object.entries(config.peers ?? {})) {
    const configuredDigest = createHash("sha256").update(peer.token).digest();
    if (timingSafeEqual(presentedDigest, configuredDigest)) {
      return peerName;
    }
  }
  return undefined;
}

function resolveRequestOrigin(request: IncomingMessage, trustedProxies?: string[]): string {
  const forwardedProto = request.headers["x-forwarded-proto"];
  const secure =
    ("encrypted" in request.socket && request.socket.encrypted) ||
    (typeof forwardedProto === "string" &&
      forwardedProto.trim().toLowerCase() === "https" &&
      isTrustedProxyAddress(request.socket.remoteAddress, trustedProxies));
  const scheme = secure ? "https" : "http";
  try {
    return new URL(`${scheme}://${request.headers.host ?? "localhost"}`).origin;
  } catch {
    return `${scheme}://localhost`;
  }
}

const a2aGatewayRoutePaths = [
  "/.well-known/agent-card.json",
  "/.well-known/agent.json",
  "/a2a/v1",
] as const;

const A2A_ACCOUNT_STATUS_FIELDS = ["unresolvedPeers", "unresolvedOutboundPeers"] as const;

function normalizeA2aChannelTarget(raw: string): string | undefined {
  const target = raw.trim().replace(/^a2a:/i, "");
  return /^[a-z0-9][a-z0-9._-]{0,63}$/.test(target) ? target : undefined;
}

function a2aReceiptSource(ctx: ChannelMessageSendTextContext) {
  const source = ctx.messageActionSource;
  return source
    ? JSON.stringify([
        source.agentId,
        source.sessionKey,
        source.sessionId,
        source.sessionLifecycleRevision ?? null,
      ])
    : undefined;
}

async function finishA2aSend(
  ctx: ChannelMessageSendTextContext,
  result: Awaited<ReturnType<typeof sendA2aChannelText>>,
  kind: "text" | "media",
) {
  const a2a =
    result.readAvailable && result.a2a.task
      ? await followA2aTask(
          {
            cfg: ctx.cfg,
            accountId: ctx.accountId,
            to: ctx.to,
            abortSignal: ctx.signal,
            assertDirectAdapterHandoff: ctx.assertDirectAdapterHandoff,
            receiptSource: a2aReceiptSource(ctx),
          },
          result.a2a.task,
        )
      : result.a2a;
  const meta = { a2a, readAvailable: result.readAvailable };
  return {
    messageId: result.messageId,
    meta,
    receipt: createMessageReceiptFromOutboundResults({
      results: [{ channel: A2A_CHANNEL_ID, messageId: result.messageId, meta }],
      kind,
    }),
  };
}

async function sendA2aMessageText(ctx: ChannelMessageSendTextContext) {
  const result = await sendA2aChannelText({
    cfg: ctx.cfg,
    accountId: ctx.accountId,
    to: ctx.to,
    text: ctx.text,
    receiptSource: a2aReceiptSource(ctx),
    taskId: ctx.replyToIdSource === "implicit" ? undefined : (ctx.replyToId ?? undefined),
    abortSignal: ctx.signal,
    assertDirectAdapterHandoff: ctx.assertDirectAdapterHandoff,
  });
  return finishA2aSend(ctx, result, "text");
}

async function sendA2aMessageFiles(
  ctx: ChannelMessageSendMediaContext | ChannelMessageSendPayloadContext,
) {
  const { sendA2aChannelFiles } = await import("./outbound-files.js");
  const result = await sendA2aChannelFiles({
    ...ctx,
    receiptSource: a2aReceiptSource(ctx),
    text: "payload" in ctx ? (ctx.payload.text ?? ctx.text) : ctx.text,
    mediaUrls: "payload" in ctx ? resolveOutboundMediaUrls(ctx.payload) : [ctx.mediaUrl],
    taskId: ctx.replyToIdSource === "implicit" ? undefined : (ctx.replyToId ?? undefined),
    abortSignal: ctx.signal,
  });
  return finishA2aSend(ctx, result, "media");
}

const a2aChannelMessageAdapter = defineChannelMessageAdapter({
  id: A2A_CHANNEL_ID,
  durableFinal: {
    capabilities: { text: true, media: true },
  },
  send: {
    payload: async (ctx) => {
      if (!readA2aQuestionPrompt(ctx.payload)) {
        if (
          ctx.payload.channelData ||
          ctx.payload.presentation ||
          ctx.payload.interactive ||
          ctx.payload.attachments?.length ||
          ctx.payload.location
        ) {
          throw new Error("A2A structured payload is not supported");
        }
        if (resolveOutboundMediaUrls(ctx.payload).length) {
          return sendA2aMessageFiles(ctx);
        }
        return sendA2aMessageText({ ...ctx, text: ctx.payload.text ?? ctx.text });
      }
      const peerName = normalizeA2aChannelTarget(ctx.to);
      if (!peerName) {
        throw new Error("A2A question target is invalid");
      }
      const messageId = await deliverA2aQuestion({
        ...ctx,
        accountId: ctx.accountId ?? DEFAULT_ACCOUNT_ID,
        peerName,
      });
      return {
        messageId,
        receipt: createMessageReceiptFromOutboundResults({
          results: [{ channel: A2A_CHANNEL_ID, messageId }],
          kind: "text",
        }),
      };
    },
    text: sendA2aMessageText,
    media: sendA2aMessageFiles,
  },
});

export const a2aChannelPlugin: ChannelPlugin<ResolvedA2aChannelAccount> = createChatChannelPlugin({
  base: {
    ...a2aChannelSetupPlugin,
    actions: a2aMessageActions,
    agentPrompt: { questionInputMode: "buttons" },
    messaging: {
      transformReplyPayload: ({ payload }) =>
        readA2aQuestionPrompt(payload)
          ? { ...payload, presentation: undefined, presentationTextMode: undefined }
          : filterA2aReplyPayload(payload),
      normalizeTarget: normalizeA2aChannelTarget,
      inferTargetChatType: () => "direct",
      targetResolver: {
        looksLikeId: (raw) => normalizeA2aChannelTarget(raw) !== undefined,
        hint: "<a2a-peer-name>",
      },
      resolveOutboundSessionRoute: ({ cfg, agentId, accountId, target }) => {
        const peerName = normalizeA2aChannelTarget(target);
        if (!peerName) {
          return null;
        }
        return buildChannelOutboundSessionRoute({
          cfg,
          agentId,
          channel: A2A_CHANNEL_ID,
          accountId,
          recipientSessionExact: true,
          peer: { kind: "direct", id: peerName },
          chatType: "direct",
          from: `${A2A_CHANNEL_ID}:${accountId ?? DEFAULT_ACCOUNT_ID}`,
          to: peerName,
        });
      },
    },
    status: createComputedAccountStatusAdapter<ResolvedA2aChannelAccount>({
      defaultRuntime: createDefaultChannelRuntimeState(DEFAULT_ACCOUNT_ID),
      collectStatusIssues: (accounts) => {
        const issues: ChannelStatusIssue[] = [];
        for (const entry of accounts) {
          const account = readAccountStatusSnapshot(entry, A2A_ACCOUNT_STATUS_FIELDS);
          if (!account) {
            continue;
          }
          const accountId = resolveEnabledConfiguredAccountId(account) ?? account.accountId;
          if (account.enabled === false || typeof accountId !== "string" || !accountId) {
            continue;
          }
          const addIssue = (message: string, fix: string) =>
            issues.push({ channel: "a2a", accountId, kind: "config", message, fix });

          const inbound = filterStringEntries(account.unresolvedPeers).filter(Boolean);
          if (inbound.length > 0) {
            addIssue(
              `A2A peer${inbound.length === 1 ? "" : "s"} ${inbound.join(", ")} cannot authenticate: the inbound token reference did not resolve, so requests from ${inbound.length === 1 ? "it are" : "them are"} rejected with 401.`,
              `Set the environment variable referenced by channels.a2a.peers.<name>.token for ${inbound.join(", ")}, then reload or restart the gateway.`,
            );
          }
          const outbound = filterStringEntries(account.unresolvedOutboundPeers).filter(Boolean);
          if (outbound.length > 0) {
            addIssue(
              `Sends to A2A peer${outbound.length === 1 ? "" : "s"} ${outbound.join(", ")} are refused: the outbound token reference did not resolve.`,
              `Set the environment variable referenced by channels.a2a.peers.<name>.outboundToken for ${outbound.join(", ")}, then reload or restart the gateway.`,
            );
          }
        }
        return issues;
      },
      buildChannelSummary: ({ snapshot }) => ({
        configured: snapshot.configured ?? false,
        running: snapshot.running ?? false,
      }),
      resolveAccountSnapshot: ({ account }) => ({
        accountId: account.accountId,
        enabled: account.enabled,
        configured: account.configured,
        extra: {
          peerCount: Object.keys(account.config.peers ?? {}).length,
          ...(account.unresolvedPeers.length > 0
            ? { unresolvedPeers: account.unresolvedPeers }
            : {}),
          ...(account.unresolvedOutboundPeers.length > 0
            ? { unresolvedOutboundPeers: account.unresolvedOutboundPeers }
            : {}),
        },
      }),
    }),
    gateway: {
      startAccount: async (ctx) => {
        const { account } = ctx;
        const config = ctx.cfg;
        if (!account.configured) {
          throw new Error(`A2A channel is not configured for account "${account.accountId}"`);
        }

        ctx.setStatus({
          accountId: account.accountId,
          running: true,
          lifecycle: "starting",
          configured: true,
          enabled: account.enabled,
        });

        const runtime = getA2aChannelRuntime();
        const a2aConfig = account.config;
        const version = runtime.version;
        // SAFETY: Gateway injects its full runtime despite the narrowed public contract.
        const channelRuntime = (ctx.channelRuntime ?? runtime.channel) as PluginRuntime["channel"];
        const store = new A2aTaskStore(
          openTerminalStore(runtime, account.accountId),
          openActiveStore(runtime, account.accountId),
        );
        const fileStore = openA2aFileStore(runtime, account.accountId);
        await store.restore();
        const push = new A2aPushNotifications(
          openA2aPushStore(runtime, account.accountId),
          store,
          account,
          (message) => ctx.log?.warn(message),
        );
        await push.restore();
        const releaseQuestionStore = bindA2aQuestionTaskStore(account.accountId, store);
        let activeStreams = 0;
        const unregisterRoutes: Array<() => void> = [];
        function resolveA2aEndpoint(request: IncomingMessage) {
          let advertisedOrigin = a2aConfig.advertisedUrl;
          if (advertisedOrigin == null) {
            const trustedProxies = runtime.config.current().gateway?.trustedProxies;
            advertisedOrigin = resolveRequestOrigin(
              request,
              trustedProxies ? [...trustedProxies] : undefined,
            );
          }
          return `${advertisedOrigin.replace(/\/+$/, "")}/a2a/v1`;
        }
        function createAgentCard(request: IncomingMessage) {
          const exposed = a2aConfig.exposeAgents;
          const agentIds = listAgentIds(config).filter(
            (agentId) => !exposed?.length || exposed.includes(agentId),
          );
          const instanceName =
            (agentIds[0] ? resolveAgentConfig(config, agentIds[0])?.name?.trim() : undefined) ||
            "OpenClaw";
          return {
            name: instanceName,
            description: "OpenClaw agent gateway using the Agent2Agent protocol.",
            supportedInterfaces: [
              {
                url: resolveA2aEndpoint(request),
                protocolBinding: "JSONRPC",
                protocolVersion: "1.0",
              },
            ],
            version,
            capabilities: {
              streaming: true,
              pushNotifications: true,
            },
            defaultInputModes:
              a2aConfig.allowRawFiles === true
                ? ["text/plain", "application/octet-stream", "image/*", "audio/*", "video/*"]
                : ["text/plain"],
            defaultOutputModes:
              a2aConfig.allowRawFiles === true
                ? ["text/plain", "application/octet-stream", "image/*", "audio/*", "video/*"]
                : ["text/plain"],
            skills: agentIds.map((agentId) => ({
              id: agentId,
              name: agentId,
              description: `OpenClaw agent ${agentId}.`,
              tags: ["openclaw"],
            })),
          };
        }

        try {
          const peerRequestTimes = new Map<string, number[]>();

          function isRateLimited(peerName: string): boolean {
            const maximum = a2aConfig.rateLimitPerMinute ?? DEFAULT_RATE_LIMIT_PER_MINUTE;
            if (maximum === 0) {
              return false;
            }
            const now = Date.now();
            const requests = (peerRequestTimes.get(peerName) ?? []).filter(
              (timestamp) => now - timestamp < RATE_LIMIT_WINDOW_MS,
            );
            if (requests.length >= maximum) {
              peerRequestTimes.set(peerName, requests);
              return true;
            }
            requests.push(now);
            peerRequestTimes.set(peerName, requests);
            return false;
          }

          async function processRpcRequest(
            input: unknown,
            peerName: string,
            streamResponse?: ServerResponse,
          ): Promise<A2aRpcResponse | undefined> {
            const parsed = A2aRpcRequestSchema.safeParse(input);
            const candidateId = isRecord(input) ? input.id : undefined;
            const id =
              typeof candidateId === "string" || typeof candidateId === "number"
                ? candidateId
                : null;
            const notification = parsed.success && !Object.hasOwn(parsed.data, "id");

            if (isRateLimited(peerName)) {
              return notification ? undefined : createRpcError(id, -32000, "Peer is rate limited");
            }

            if (!parsed.success) {
              return createRpcError(id, -32600, "Invalid JSON-RPC request");
            }

            const request = parsed.data;

            let result: unknown;
            try {
              const method = resolveA2aRpcMethod(request.method);
              if (method === undefined) {
                throw new A2aProtocolError(-32601, `Method not found: ${request.method}`);
              }
              if (method === "unsupported") {
                throw new A2aProtocolError(-32004, "Unsupported A2A operation");
              }

              const streaming = method === "SendStreamingMessage" || method === "SubscribeToTask";
              if (streaming && (!streamResponse || notification)) {
                throw new A2aProtocolError(
                  -32600,
                  "Streaming requires a single request with an id",
                );
              }
              if (streaming && activeStreams >= 64) {
                throw new A2aProtocolError(-32000, "A2A stream capacity reached; retry later");
              }
              const openStream = (task: Parameters<typeof streamA2aTask>[0]["task"]) => {
                if (!streamResponse) {
                  return;
                }
                activeStreams++;
                streamA2aTask({
                  response: streamResponse,
                  id,
                  task,
                  store,
                  signal: ctx.abortSignal,
                  release: () => {
                    activeStreams--;
                  },
                });
              };

              if (method === "ListTasks") {
                const params = A2aListTasksParamsSchema.safeParse(request.params ?? {});
                if (!params.success) {
                  throw new A2aProtocolError(
                    -32602,
                    `Invalid ListTasks params: ${params.error.issues.map((issue) => `${issue.path.join(".") || "params"}: ${issue.message}`).join("; ")}`,
                  );
                }
                const envelopeBytes =
                  Buffer.byteLength(JSON.stringify({ jsonrpc: "2.0", id, result: null })) - 4;
                result = store.list(peerName, params.data, MAX_RESPONSE_BODY_BYTES - envelopeBytes);
              } else if (method === "CreateTaskPushNotificationConfig") {
                const parsedConfig = A2aPushConfigSchema.safeParse(request.params);
                if (!parsedConfig.success || !parsedConfig.data.taskId) {
                  throw new A2aProtocolError(
                    -32602,
                    "Push configuration requires taskId and a valid URL",
                  );
                }
                const { taskId } = parsedConfig.data;
                if (!store.get(taskId, peerName)) {
                  throw new A2aProtocolError(-32001, "Task not found");
                }
                result = await push.create(
                  { ...parsedConfig.data, taskId, id: parsedConfig.data.id ?? randomUUID() },
                  peerName,
                );
              } else if (
                method === "GetTaskPushNotificationConfig" ||
                method === "ListTaskPushNotificationConfigs" ||
                method === "DeleteTaskPushNotificationConfig"
              ) {
                const params = A2aPushRequestSchema.safeParse(request.params);
                if (
                  !params.success ||
                  (method !== "ListTaskPushNotificationConfigs" && !params.data.id)
                ) {
                  throw new A2aProtocolError(-32602, "Invalid push configuration request");
                }
                const { taskId, id: configId, pageSize, pageToken } = params.data;
                result =
                  method === "ListTaskPushNotificationConfigs"
                    ? push.list(taskId, peerName, pageSize, pageToken)
                    : method === "GetTaskPushNotificationConfig"
                      ? push.get(taskId, configId!, peerName)
                      : await push.delete(taskId, configId!, peerName);
              } else if (method === "SendMessage" || method === "SendStreamingMessage") {
                const send = A2aSendMessageParamsSchema.safeParse(request.params);
                if (!send.success) {
                  throw new A2aProtocolError(
                    -32602,
                    "Invalid SendMessage params: message and parts required",
                  );
                }
                const message = send.data.message;
                const files = extractA2aMessageFiles(
                  message.parts,
                  a2aConfig.allowRawFiles === true,
                );
                if (files.length) {
                  assertA2aFileRetention(config.attachments?.ttlHours);
                }
                const notificationConfig = send.data.configuration?.taskPushNotificationConfig;
                if (notificationConfig) {
                  await push.validate(notificationConfig, peerName);
                  if (
                    notificationConfig.taskId &&
                    notificationConfig.taskId !== send.data.message.taskId
                  ) {
                    throw new A2aProtocolError(-32602, "Push taskId must match the message taskId");
                  }
                }
                const text =
                  extractA2aMessageText(message.parts, true) ??
                  (files.length ? "<media:attachment>" : undefined);
                if (!text) {
                  throw new A2aProtocolError(
                    -32602,
                    "Message must contain at least one usable text or file part",
                  );
                }
                const messageId = message.messageId ?? randomUUID();
                let task;
                if (message.taskId !== undefined) {
                  if (files.length) {
                    throw new A2aProtocolError(
                      -32004,
                      "Question answers require text; send files in a new task",
                    );
                  }
                  const referencedTask = store.get(message.taskId, peerName);
                  if (!referencedTask) {
                    throw new A2aProtocolError(-32001, "Task not found");
                  }
                  if (
                    message.contextId !== undefined &&
                    message.contextId !== referencedTask.contextId
                  ) {
                    throw new A2aProtocolError(
                      -32602,
                      "Message contextId does not match the referenced task",
                    );
                  }
                  if (message.messageId === undefined) {
                    throw new A2aProtocolError(
                      -32602,
                      "Task continuation requires a stable messageId",
                    );
                  }
                  task = await store.continue(
                    referencedTask.id,
                    peerName,
                    messageId,
                    async (questionId) => {
                      const { questionGatewayRuntime } =
                        await import("openclaw/plugin-sdk/question-gateway-runtime");
                      const outcome = await questionGatewayRuntime.resolveText({
                        cfg: config,
                        version: 2,
                        questionId,
                        inputText: text,
                        caller: {
                          channelId: A2A_CHANNEL_ID,
                          accountId: account.accountId,
                          senderId: peerName,
                        },
                        authorize: () =>
                          referencedTask.status.state === "TASK_STATE_INPUT_REQUIRED" &&
                          referencedTask.status.message?.messageId === questionId,
                      });
                      if (outcome.status !== "answered") {
                        throw new A2aProtocolError(
                          -32004,
                          outcome.status === "denied"
                            ? "Question answer was not authorized"
                            : "Question is no longer pending",
                        );
                      }
                    },
                  );
                } else {
                  task = await store.create(
                    message.contextId ?? `ctx-${randomUUID()}`,
                    peerName,
                    messageId,
                  );
                }
                if (notificationConfig) {
                  await push.create(
                    {
                      ...notificationConfig,
                      taskId: task.id,
                      id: notificationConfig.id ?? "initial",
                    },
                    peerName,
                  );
                }
                if (message.taskId === undefined && store.start(task.id)) {
                  void runDetachedWebhookWork(async () => {
                    await dispatchA2aInbound({
                      account,
                      config,
                      channelRuntime,
                      events: runtime.events,
                      publishReplyMedia: (payloads, agentId, signal) =>
                        publishA2aReplyFiles({
                          payloads,
                          cfg: config,
                          agentId,
                          allowRawFiles: a2aConfig.allowRawFiles === true,
                          signal,
                        }),
                      store,
                      taskId: task.id,
                      contextId: task.contextId,
                      messageId,
                      peerName,
                      text,
                      files,
                      signal: ctx.abortSignal,
                    });
                  })
                    .catch((error: unknown) => store.fail(task.id, error))
                    .catch((error: unknown) => {
                      ctx.log?.error(`A2A task persistence failed: ${String(error)}`);
                    });
                }

                if (streaming) {
                  openStream(task);
                  return undefined;
                }
                if (!send.data.configuration?.returnImmediately) {
                  const timeoutMs = a2aConfig.replyTimeoutMs ?? DEFAULT_REPLY_TIMEOUT_MS;
                  await store.wait(task, timeoutMs);
                }
                result = { task };
              } else {
                const taskParams = A2aTaskRequestParamsSchema.safeParse(request.params);
                if (!taskParams.success) {
                  throw new A2aProtocolError(-32602, "Invalid task params: id is required");
                }
                const task = store.get(taskParams.data.id, peerName);
                if (!task) {
                  throw new A2aProtocolError(-32001, "Task not found");
                }
                if (streaming) {
                  if (isTerminalTask(task)) {
                    throw new A2aProtocolError(
                      -32004,
                      "Cannot subscribe to a terminal task; use GetTask to read its result",
                    );
                  }
                  openStream(task);
                  return undefined;
                }
                result = method === "CancelTask" ? await store.cancel(task.id, peerName) : task;
              }
            } catch (error) {
              if (notification) {
                return undefined;
              }
              if (error instanceof A2aProtocolError) {
                return createRpcError(id, error.code, error.message);
              }
              return createRpcError(id, -32000, "A2A request could not be processed");
            }

            return notification ? undefined : { jsonrpc: "2.0", id, result };
          }

          const handler = async (
            request: IncomingMessage,
            response: ServerResponse,
          ): Promise<boolean> => {
            const pathname = new URL(request.url ?? "/", "http://localhost").pathname;
            if (
              request.method === "GET" &&
              (pathname === "/.well-known/agent-card.json" ||
                pathname === "/.well-known/agent.json")
            ) {
              writeJsonResponse(response, 200, createAgentCard(request));
              return true;
            }

            if ((request.method === "GET" || request.method === "HEAD") && pathname === "/a2a/v1") {
              const peerName = resolvePeerName(request, a2aConfig);
              if (!peerName) {
                writeJsonResponse(response, 401, { error: "Unauthorized" });
                return true;
              }
              if (isRateLimited(peerName)) {
                writeJsonResponse(response, 429, { error: "Peer is rate limited" });
                return true;
              }
              const id = new URL(request.url ?? "/", "http://localhost").searchParams.get("file");
              const file =
                id && /^[a-f0-9-]{36}$/.test(id)
                  ? await readA2aFile(fileStore, id, peerName)
                  : undefined;
              if (!file) {
                writeJsonResponse(response, 404, { error: "File not found" });
                return true;
              }
              for (const [name, value] of Object.entries(
                buildHostedOutboundMediaResponseHeaders({
                  ...file.metadata,
                  byteLength: file.sizeBytes,
                }),
              )) {
                response.setHeader(name, value);
              }
              response.statusCode = 200;
              response.end(request.method === "HEAD" ? undefined : Buffer.from(file.bytes));
              return true;
            }

            if (request.method !== "POST" || pathname !== "/a2a/v1") {
              writeJsonResponse(response, 404, { error: "Not found" });
              return true;
            }

            const peerName = resolvePeerName(request, a2aConfig);
            if (!peerName) {
              writeJsonResponse(response, 401, {
                error: "Unauthorized; configure channels.a2a.peers with a matching Bearer token",
              });
              return true;
            }

            let body: string;
            try {
              body = await readRequestBodyWithLimit(request, {
                maxBytes: MAX_REQUEST_BODY_BYTES,
                destroyOnLimit: false,
              });
            } catch (error) {
              const bodyRejection = isRequestBodyLimitError(error, "PAYLOAD_TOO_LARGE")
                ? { statusCode: 413, body: { error: "Request body exceeds the 1 MiB limit" } }
                : isRequestBodyLimitError(error, "REQUEST_BODY_TIMEOUT")
                  ? {
                      statusCode: 200,
                      body: createRpcError(null, -32000, "Request body could not be read"),
                    }
                  : undefined;
              if (bodyRejection) {
                response.setHeader("cache-control", "no-store");
                await sendHttpRequestRejection(
                  request,
                  response,
                  bodyRejection.statusCode,
                  JSON.stringify(bodyRejection.body),
                  "application/json; charset=utf-8",
                );
                return true;
              }
              writeJsonResponse(
                response,
                200,
                createRpcError(null, -32000, "Request body could not be read"),
              );
              return true;
            }

            let payload: unknown;
            try {
              payload = JSON.parse(body);
            } catch {
              writeJsonResponse(response, 200, createRpcError(null, -32700, "Parse error"));
              return true;
            }

            let result: A2aRpcResponse | A2aRpcResponse[] | undefined;
            if (Array.isArray(payload)) {
              if (payload.length === 0) {
                writeJsonResponse(
                  response,
                  200,
                  createRpcError(null, -32600, "Invalid JSON-RPC request"),
                );
                return true;
              }
              if (payload.length > MAX_BATCH_REQUESTS) {
                const error = isRateLimited(peerName)
                  ? createRpcError(null, -32000, "Peer is rate limited")
                  : createRpcError(
                      null,
                      -32000,
                      `A2A batch exceeds the ${MAX_BATCH_REQUESTS} request limit`,
                    );
                writeRpcResponse(response, error);
                return true;
              }
              const responses = (
                await Promise.all(payload.map((entry) => processRpcRequest(entry, peerName)))
              ).filter((entry): entry is A2aRpcResponse => entry !== undefined);
              result = responses.length > 0 ? responses : undefined;
            } else {
              result = await processRpcRequest(payload, peerName, response);
              if (response.headersSent) {
                return true;
              }
            }
            if (result) {
              writeRpcResponse(response, result);
            } else {
              response.statusCode = 200;
              response.end();
            }
            return true;
          };

          for (const routePath of a2aGatewayRoutePaths) {
            unregisterRoutes.push(
              registerPluginHttpRoute({
                path: routePath,
                auth: "plugin",
                match: "exact",
                pluginId: "a2a",
                source: "a2a-gateway",
                accountId: account.accountId,
                throwOnFailure: true,
                handler,
              }),
            );
          }

          ctx.setStatus(channelReadyPatch({ accountId: account.accountId }));
          await waitUntilAbort(ctx.abortSignal);
        } finally {
          clearA2aTaskReadReceipts();
          for (const unregister of unregisterRoutes.toReversed()) {
            unregister();
          }
          releaseQuestionStore();
          await push.stop();
          await store.stop();
          ctx.setStatus(channelStoppedPatch({ accountId: account.accountId }));
        }
      },
    },
    message: a2aChannelMessageAdapter,
  },
  outbound: {
    base: { deliveryMode: "direct" },
    attachedResults: {
      channel: A2A_CHANNEL_ID,
      sendText: sendA2aChannelText,
      sendMedia: async (ctx) => {
        if (!ctx.mediaUrl) {
          throw new Error("A2A media send requires mediaUrl");
        }
        return (await import("./outbound-files.js")).sendA2aChannelFiles({
          ...ctx,
          mediaUrls: [ctx.mediaUrl],
        });
      },
    },
  },
});
