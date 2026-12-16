import { randomUUID } from "node:crypto";
import type { OpenClawConfig } from "openclaw/plugin-sdk/config-contracts";
import { PlatformMessageNotDispatchedError } from "openclaw/plugin-sdk/error-runtime";
import { readProviderJsonResponse } from "openclaw/plugin-sdk/provider-http";
import {
  fetchWithSsrFGuard,
  ssrfPolicyFromHttpBaseUrlAllowedOrigin,
} from "openclaw/plugin-sdk/ssrf-runtime";
import { z } from "zod";
import { resolveA2aChannelAccount } from "./accounts.js";
import { extractA2aMessageFiles, type A2aFilePart } from "./protocol.js";
import {
  a2aPeerScope,
  currentReceiptGeneration,
  recordAcceptedSend,
  pruneTaskReceipts,
  getTaskReceipt,
  watchTaskReplacement,
} from "./task-receipts.js";

const A2A_OUTBOUND_TIMEOUT_MS = 30_000;

export const A2aRemoteTaskSchema = z
  .object({
    id: z.string().min(1),
    contextId: z.string().optional(),
    status: z
      .object({
        state: z
          .string()
          .min(1)
          .transform(
            (state) =>
              `TASK_STATE_${state
                .replace(/^TASK_STATE_/, "")
                .replaceAll("-", "_")
                .toUpperCase()}`,
          ),
      })
      .passthrough()
      .optional(),
    artifacts: z
      .array(
        z
          .object({
            artifactId: z.string().optional(),
            parts: z.array(z.unknown()),
          })
          .passthrough(),
      )
      .optional(),
  })
  .passthrough();

export type A2aRemoteTask = z.infer<typeof A2aRemoteTaskSchema>;
export type A2aPeerRequest = {
  cfg: OpenClawConfig;
  accountId?: string | null;
  to: string;
  assertDirectAdapterHandoff?: () => void;
  abortSignal?: AbortSignal;
  receiptSource?: string;
  directOperator?: boolean;
};

export function a2aTaskOutcome(task: A2aRemoteTask) {
  switch (task.status?.state) {
    case "TASK_STATE_COMPLETED":
      return "completed";
    case "TASK_STATE_FAILED":
      return "failed";
    case "TASK_STATE_CANCELED":
      return "canceled";
    case "TASK_STATE_REJECTED":
      return "rejected";
    case "TASK_STATE_INPUT_REQUIRED":
      return "input_required";
    case "TASK_STATE_AUTH_REQUIRED":
      return "auth_required";
    default:
      return "pending";
  }
}

const A2aOutboundResponseSchema = z.object({
  jsonrpc: z.string().optional(),
  id: z.union([z.string(), z.number(), z.null()]).optional(),
  error: z
    .object({
      code: z.number(),
      message: z.string(),
    })
    .optional(),
  result: z.unknown().optional(),
});

export function resolveA2aOutboundPeer(params: A2aPeerRequest) {
  const account = resolveA2aChannelAccount({
    cfg: params.cfg,
    accountId: params.accountId,
  });
  if (!account.enabled || account.accountId !== "default") {
    throw new Error("A2A outbound tasks require the enabled default account");
  }
  const peerName = params.to.replace(/^a2a:/i, "").trim();
  const peer = account.config.peers?.[peerName];
  if (!peer?.url) {
    throw new PlatformMessageNotDispatchedError(
      `peer ${peerName} has no url configured for outbound A2A`,
      { cause: undefined, retryable: false },
    );
  }
  if (account.unresolvedOutboundPeers.includes(peerName)) {
    throw new PlatformMessageNotDispatchedError(
      `peer ${peerName} outboundToken reference did not resolve; set the variable and reload before sending`,
      { cause: undefined, retryable: false },
    );
  }

  return { accountId: account.accountId, peerName, peer: { ...peer, url: peer.url } };
}

export function a2aRequestScope(params: A2aPeerRequest) {
  const { accountId, peerName, peer } = resolveA2aOutboundPeer(params);
  return a2aPeerScope({ accountId, peerName, url: peer.url, outboundToken: peer.outboundToken });
}

export function admitA2aTask(params: A2aPeerRequest, taskId: string) {
  params.abortSignal?.throwIfAborted();
  params.assertDirectAdapterHandoff?.();
  const scope = a2aRequestScope(params);
  pruneTaskReceipts();
  const receipt = getTaskReceipt(scope, taskId);
  if (
    !params.directOperator &&
    (!params.receiptSource || !receipt || receipt.source !== params.receiptSource)
  ) {
    throw new Error(
      "A2A task access requires a SendMessage receipt from this exact agent/session incarnation and configured peer. Missing, expired or restarted receipts cannot be recovered from a task ID alone; ask an operator to reconcile, do not resend the task.",
    );
  }
  const pending = params.directOperator ? undefined : watchTaskReplacement(scope, taskId);
  return {
    contextId: params.directOperator ? undefined : receipt?.contextId,
    assertCurrent: () => {
      params.abortSignal?.throwIfAborted();
      params.assertDirectAdapterHandoff?.();
      if (a2aRequestScope(params) !== scope) {
        throw new Error("A2A peer configuration changed during task access");
      }
      pending?.assertCurrent();
    },
    release() {
      pending?.release();
    },
  };
}

export async function callA2aPeer(
  params: A2aPeerRequest,
  method: "SendMessage" | "GetTask",
  rpcParams: Record<string, unknown>,
): Promise<{ result: unknown; correlated: boolean }> {
  const { peerName, peer } = resolveA2aOutboundPeer(params);
  const scope = a2aRequestScope(params);
  const generation = currentReceiptGeneration();
  const requestId = randomUUID();
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "A2A-Version": "1.0",
  };
  if (peer.outboundToken) {
    headers.authorization = `Bearer ${peer.outboundToken}`;
  }

  const request: { jsonrpc: string; id: string; method: string; params: Record<string, unknown> } =
    {
      jsonrpc: "2.0",
      id: requestId,
      method,
      params: rpcParams,
    };
  const timeout = AbortSignal.timeout(A2A_OUTBOUND_TIMEOUT_MS);
  const signal = params.abortSignal ? AbortSignal.any([params.abortSignal, timeout]) : timeout;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    signal.throwIfAborted();
    const body = JSON.stringify(request);
    if (Buffer.byteLength(body) > 1024 * 1024) {
      throw new Error("A2A request exceeds the 1 MiB JSON limit");
    }
    const { response, release } = await fetchWithSsrFGuard({
      url: peer.url,
      timeoutMs: A2A_OUTBOUND_TIMEOUT_MS,
      signal,
      policy: ssrfPolicyFromHttpBaseUrlAllowedOrigin(peer.url),
      auditContext: method === "SendMessage" ? "a2a.outbound_send" : "a2a.outbound_get_task",
      maxRedirects: 0,
      beforeRequest: params.assertDirectAdapterHandoff,
      init: {
        method: "POST",
        headers: { ...headers },
        body,
      },
    });
    try {
      if (!response.ok && response.status !== 400) {
        throw new Error(
          `outbound A2A request to peer ${peerName} failed (HTTP ${response.status})`,
        );
      }

      const raw = await readProviderJsonResponse(response, `peer ${peerName} A2A response`, {
        requestHeaders: headers,
        maxBytes: 1024 * 1024,
      });
      const parsed = A2aOutboundResponseSchema.safeParse(raw);
      const revokeReported = () => {
        if (method !== "SendMessage") {
          return;
        }
        const envelope = z.object({ result: z.unknown().optional() }).safeParse(raw);
        const result = envelope.success ? envelope.data.result : undefined;
        const reference = z
          .union([
            z
              .object({ kind: z.literal("task"), id: z.string().optional() })
              .transform((task) => task.id),
            z
              .object({ task: z.object({ id: z.string().optional() }).optional() })
              .transform((value) => value.task?.id),
          ])
          .safeParse(result);
        if (reference.success) {
          recordAcceptedSend({
            peerScope: scope,
            taskId: reference.data,
            source: undefined,
            contextId: undefined,
            generation,
          });
        }
      };
      if (!parsed.success || (parsed.data.error && Object.hasOwn(parsed.data, "result"))) {
        revokeReported();
        throw new Error(`peer ${peerName} returned an invalid A2A JSON-RPC response`);
      }

      const correlated = parsed.data.jsonrpc === "2.0" && parsed.data.id === request.id;
      if (!response.ok && !(attempt === 0 && correlated && parsed.data.error?.code === -32009)) {
        revokeReported();
        throw new Error(
          `outbound A2A request to peer ${peerName} failed (HTTP ${response.status})`,
        );
      }
      if (
        (method === "GetTask" && !correlated) ||
        (parsed.data.id !== undefined && parsed.data.id !== request.id)
      ) {
        revokeReported();
        throw new Error(`peer ${peerName} returned an uncorrelated A2A JSON-RPC response`);
      }
      if (parsed.data.error) {
        if (attempt === 0 && correlated && [-32601, -32009].includes(parsed.data.error.code)) {
          request.method = method === "SendMessage" ? "message/send" : "tasks/get";
          headers["A2A-Version"] = "0.3";
          if (method === "SendMessage") {
            const message = z
              .object({
                messageId: z.string(),
                role: z.string(),
                contextId: z.string().optional(),
                taskId: z.string().optional(),
                parts: z.array(z.unknown()),
              })
              .parse(rpcParams.message);
            request.params = {
              message: {
                ...message,
                kind: "message",
                role: "user",
                parts: message.parts.map((part) => {
                  const text = z.object({ text: z.string() }).safeParse(part);
                  if (text.success) {
                    return { kind: "text", text: text.data.text };
                  }
                  const file = z
                    .object({
                      raw: z.string().optional(),
                      url: z.string().optional(),
                      filename: z.string().optional(),
                      mediaType: z.string().optional(),
                    })
                    .parse(part);
                  return {
                    kind: "file",
                    file: {
                      ...(file.raw !== undefined ? { bytes: file.raw } : { uri: file.url }),
                      name: file.filename,
                      mimeType: file.mediaType,
                    },
                  };
                }),
              },
              configuration: { blocking: false },
            };
            request.id = randomUUID();
          }
          continue;
        }
        throw new Error(
          `outbound A2A request to peer ${peerName} failed: ${parsed.data.error.message}`,
        );
      }

      if (!parsed.data.result) {
        throw new Error(`peer ${peerName} returned an A2A response without a result`);
      }

      return { result: parsed.data.result, correlated };
    } finally {
      await release();
    }
  }

  throw new Error(`outbound A2A request to peer ${peerName} exhausted its compatibility retry`);
}

const A2aSendResultSchema = z
  .object({
    task: A2aRemoteTaskSchema.optional(),
    message: z
      .object({ messageId: z.string().min(1), parts: z.array(z.unknown()) })
      .passthrough()
      .optional(),
  })
  .refine((value) => Boolean(value.task) !== Boolean(value.message));

export async function sendA2aChannelText(
  params: A2aPeerRequest & { text: string; taskId?: string; files?: A2aFilePart[] },
) {
  const files = extractA2aMessageFiles(
    params.files ?? [],
    resolveA2aChannelAccount({ cfg: params.cfg, accountId: params.accountId }).config
      .allowRawFiles === true,
  );
  const messageId = randomUUID();
  const { peerName } = resolveA2aOutboundPeer(params);
  const scope = a2aRequestScope(params);
  const generation = currentReceiptGeneration();
  const admitted = params.taskId ? admitA2aTask(params, params.taskId) : undefined;
  let response: Awaited<ReturnType<typeof callA2aPeer>>;
  try {
    response = await callA2aPeer(
      {
        ...params,
        assertDirectAdapterHandoff: admitted?.assertCurrent ?? params.assertDirectAdapterHandoff,
      },
      "SendMessage",
      {
        message: {
          messageId,
          role: "ROLE_USER",
          ...(params.taskId ? { taskId: params.taskId } : { contextId: `ctx-oc-${peerName}` }),
          parts: [...(params.text ? [{ text: params.text }] : []), ...files],
        },
        configuration: { returnImmediately: true },
      },
    );
    admitted?.assertCurrent();
  } finally {
    admitted?.release();
  }
  const raw = response.result;
  const normalized =
    typeof raw === "object" && raw !== null && "kind" in raw
      ? raw.kind === "task"
        ? { task: raw }
        : raw.kind === "message"
          ? { message: raw }
          : raw
      : raw;
  const result = A2aSendResultSchema.safeParse(normalized);
  const reported = z
    .object({ task: z.object({ id: z.string().optional() }).optional() })
    .safeParse(normalized);
  const revoke = () =>
    recordAcceptedSend({
      peerScope: scope,
      taskId: reported.success ? reported.data.task?.id : undefined,
      source: undefined,
      contextId: undefined,
      generation,
    });
  if (!result.success) {
    revoke();
    throw new Error(`peer ${peerName} returned an A2A result without a valid task or message`);
  }
  const { task, message } = result.data;
  if (
    params.taskId &&
    (task?.id !== params.taskId || (admitted?.contextId && task?.contextId !== admitted.contextId))
  ) {
    revoke();
    throw new Error(
      "peer returned a mismatched A2A task/context for the continuation; do not resend",
    );
  }
  const readAvailable = recordAcceptedSend({
    peerScope: scope,
    taskId: task?.id,
    source: response.correlated ? params.receiptSource : undefined,
    contextId: task?.contextId,
    generation,
  });
  return {
    to: params.to,
    messageId: task?.id ?? message!.messageId,
    readAvailable,
    a2a:
      task && !readAvailable
        ? {
            outcome: "pending",
            task: undefined,
            message: undefined,
            tracking: "unavailable",
            reason:
              "Send accepted, but no safe source receipt could be granted (collision, shutdown or invalid context). Ask an operator to reconcile; do not resend the task.",
          }
        : { outcome: task ? a2aTaskOutcome(task) : "completed", task, message },
  };
}

export async function getA2aRemoteTask(params: A2aPeerRequest & { taskId: string }) {
  const admitted = admitA2aTask(params, params.taskId);
  try {
    const response = await callA2aPeer(
      { ...params, assertDirectAdapterHandoff: admitted.assertCurrent },
      "GetTask",
      { id: params.taskId, historyLength: 0 },
    );
    admitted.assertCurrent();
    const result = A2aRemoteTaskSchema.safeParse(response.result);
    if (
      !result.success ||
      !result.data.status ||
      result.data.id !== params.taskId ||
      (admitted.contextId && result.data.contextId !== admitted.contextId)
    ) {
      throw new Error("peer returned an invalid or mismatched A2A task/context");
    }
    return result.data;
  } catch (error) {
    admitted.assertCurrent();
    throw error;
  } finally {
    admitted.release();
  }
}
