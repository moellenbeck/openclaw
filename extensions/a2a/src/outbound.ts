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
import type { A2aFilePart } from "./protocol.js";

const A2A_OUTBOUND_TIMEOUT_MS = 30_000;

export const A2aRemoteTaskSchema = z
  .object({
    id: z.string().min(1),
    contextId: z.string().optional(),
    status: z
      .object({
        state: z.enum([
          "TASK_STATE_SUBMITTED",
          "TASK_STATE_WORKING",
          "TASK_STATE_COMPLETED",
          "TASK_STATE_FAILED",
          "TASK_STATE_CANCELED",
          "TASK_STATE_REJECTED",
          "TASK_STATE_INPUT_REQUIRED",
          "TASK_STATE_AUTH_REQUIRED",
        ]),
      })
      .passthrough()
      .optional(),
    artifacts: z
      .array(
        z
          .object({
            artifactId: z.string(),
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
  error: z
    .object({
      code: z.number(),
      message: z.string(),
    })
    .optional(),
  result: z.unknown().optional(),
});

export async function callA2aPeer(
  params: A2aPeerRequest,
  method: "SendMessage" | "GetTask",
  rpcParams: Record<string, unknown>,
): Promise<unknown> {
  const account = resolveA2aChannelAccount({
    cfg: params.cfg,
    accountId: params.accountId,
  });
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

  const requestId = randomUUID();
  const headers: Record<string, string> = {
    "content-type": "application/json",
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
        headers,
        body: JSON.stringify(request),
      },
    });
    try {
      if (!response.ok) {
        throw new Error(
          `outbound A2A request to peer ${peerName} failed (HTTP ${response.status})`,
        );
      }

      const parsed = A2aOutboundResponseSchema.safeParse(
        await readProviderJsonResponse(response, `peer ${peerName} A2A response`, {
          requestHeaders: headers,
        }),
      );
      if (!parsed.success) {
        throw new Error(`peer ${peerName} returned an invalid A2A JSON-RPC response`);
      }

      if (parsed.data.error) {
        if (attempt === 0 && parsed.data.error.code === -32601) {
          request.method = method === "SendMessage" ? "message/send" : "tasks/get";
          continue;
        }
        throw new Error(
          `outbound A2A request to peer ${peerName} failed: ${parsed.data.error.message}`,
        );
      }

      if (!parsed.data.result) {
        throw new Error(`peer ${peerName} returned an A2A response without a result`);
      }

      return parsed.data.result;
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
  const messageId = randomUUID();
  const peerName = params.to.replace(/^a2a:/i, "").trim();
  const result = A2aSendResultSchema.safeParse(
    await callA2aPeer(params, "SendMessage", {
      message: {
        messageId,
        role: "ROLE_USER",
        ...(params.taskId ? { taskId: params.taskId } : { contextId: `ctx-oc-${peerName}` }),
        parts: [...(params.text ? [{ text: params.text }] : []), ...(params.files ?? [])],
      },
      configuration: { returnImmediately: true },
    }),
  );
  if (!result.success) {
    throw new Error(`peer ${peerName} returned an A2A result without a valid task or message`);
  }
  const { task, message } = result.data;
  if (params.taskId && task?.id !== params.taskId) {
    throw new Error("peer returned a mismatched A2A task for the continuation");
  }
  return {
    to: params.to,
    messageId: task?.id ?? message!.messageId,
    a2a: { outcome: task ? a2aTaskOutcome(task) : "completed", task, message },
  };
}

export async function getA2aRemoteTask(params: A2aPeerRequest & { taskId: string }) {
  const result = A2aRemoteTaskSchema.safeParse(
    await callA2aPeer(params, "GetTask", {
      id: params.taskId,
    }),
  );
  if (!result.success || !result.data.status || result.data.id !== params.taskId) {
    throw new Error("peer returned an invalid or mismatched A2A task");
  }
  return result.data;
}
