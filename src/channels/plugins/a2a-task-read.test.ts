import { afterEach, describe, expect, it, vi } from "vitest";
import { runMessageAction } from "../../infra/outbound/message-action-runner.js";
import {
  initializeGlobalHookRunner,
  resetGlobalHookRunner,
} from "../../plugins/hook-runner-global.js";
import { createPluginRegistry } from "../../plugins/registry.js";
import { resetPluginRuntimeStateForTest, setActivePluginRegistry } from "../../plugins/runtime.js";
import type { PluginRuntime } from "../../plugins/runtime/types.js";
import { createPluginRecord } from "../../plugins/status.test-fixtures.js";
import { mockPinnedHostnameResolution } from "../../test-helpers/ssrf.js";
import { loadBundledPluginFacade } from "../../test-utils/bundled-plugin-public-surface.js";
import { dispatchChannelMessageAction } from "./message-action-dispatch.js";
import type { ChannelMessageActionContext, ChannelPlugin } from "./types.public.js";

function requestBodyText(body: unknown): string {
  if (typeof body !== "string") {
    throw new Error("expected the request body to be a JSON string");
  }
  return body;
}

const { a2aChannelPlugin } = await loadBundledPluginFacade<{ a2aChannelPlugin: ChannelPlugin }>({
  pluginId: "a2a",
  artifactBasename: "api.js",
});
let fixtureId = 0;

afterEach(() => {
  resetGlobalHookRunner();
  resetPluginRuntimeStateForTest();
  vi.restoreAllMocks();
});

function fixture(taskIdOverride?: string) {
  mockPinnedHostnameResolution();
  const sequence = ++fixtureId;
  const taskId = taskIdOverride ?? `host-task-${sequence}`;
  const owner = createPluginRegistry({
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    runtime: {} as PluginRuntime,
    activateGlobalSideEffects: false,
  });
  const record = createPluginRecord({ id: "a2a", origin: "bundled" });
  owner.registry.plugins.push(record);
  const api = owner.createApi(record, { config: {}, registrationMode: "full" });
  api.registerChannel({ plugin: a2aChannelPlugin });
  setActivePluginRegistry(owner.registry);
  let contextId = `fixture-context-${sequence}`;
  let state = "TASK_STATE_COMPLETED";
  const methods: string[] = [];
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
    const rpc = JSON.parse(requestBodyText(init?.body)) as {
      id: string;
      method: string;
      params: { message?: { contextId: string }; id?: string };
    };
    methods.push(rpc.method);
    if (rpc.params.message) {
      contextId = rpc.params.message.contextId;
    }
    const task = {
      id: taskId,
      contextId,
      status: { state },
      artifacts:
        state === "TASK_STATE_COMPLETED"
          ? [{ artifactId: "answer", parts: [{ text: `Synthetic answer ${sequence}` }] }]
          : [],
    };
    return new Response(
      JSON.stringify({
        jsonrpc: "2.0",
        id: rpc.id,
        result: rpc.method === "SendMessage" ? { task } : task,
      }),
      { headers: { "content-type": "application/json" } },
    );
  });
  const context: ChannelMessageActionContext = {
    channel: "a2a",
    action: "send",
    params: { to: "peer", message: "Synthetic request" },
    cfg: {
      channels: {
        a2a: {
          enabled: true,
          peers: {
            peer: {
              token: "fixture-inbound",
              outboundToken: "fixture-outbound",
              url: "https://peer.example.test/a2a/v1",
            },
            other: {
              token: "fixture-other-inbound",
              outboundToken: "fixture-outbound",
              url: "https://peer.example.test/a2a/v1",
            },
          },
        },
      },
    },
    accountId: "default",
    requesterAccountId: "telegram-default",
    requesterSenderId: "fixture-human",
    agentId: "main",
    sessionKey: `agent:main:telegram:group:fixture-${sequence}`,
    sessionId: `fixture-session-${sequence}`,
    conversationReadOrigin: "delegated",
    toolContext: { currentChannelProvider: "telegram", currentChannelId: "fixture-human-chat" },
    assertDirectAdapterHandoff: () => undefined,
  };
  const readContext: ChannelMessageActionContext = {
    ...context,
    messageActionSource: {
      agentId: context.agentId!,
      sessionKey: context.sessionKey!,
      sessionId: context.sessionId!,
    },
    action: "read",
    params: { to: "peer", messageId: taskId },
  };
  return {
    context,
    readContext,
    record,
    registry: owner.registry,
    addSendingHook: (
      handler: (event: { content: string }) => { cancel?: boolean; content?: string },
    ) => {
      api.on("message_sending", handler);
      initializeGlobalHookRunner(owner.registry);
    },
    fetch,
    methods,
    complete: () => {
      state = "TASK_STATE_COMPLETED";
    },
  };
}

async function sendThroughCore(ctx: ChannelMessageActionContext, attested = true) {
  const result = await runMessageAction({
    cfg: ctx.cfg,
    action: "send",
    params: { ...ctx.params, channel: "a2a", target: ctx.params.to },
    agentId: ctx.agentId ?? undefined,
    sessionKey: ctx.sessionKey ?? undefined,
    sessionId: ctx.sessionId ?? undefined,
    messageActionSource:
      attested && ctx.agentId && ctx.sessionKey && ctx.sessionId
        ? { agentId: ctx.agentId, sessionKey: ctx.sessionKey, sessionId: ctx.sessionId }
        : undefined,
    defaultAccountId: ctx.accountId ?? undefined,
    gatewayOwnedDelivery: true,
    skipQueue: true,
    dryRun: ctx.dryRun,
    messageActionAuthorization: {
      requesterAccountId: ctx.requesterAccountId ?? undefined,
      toolContext: ctx.toolContext,
    },
    assertDirectAdapterHandoff: ctx.assertDirectAdapterHandoff,
  });
  if (result.kind !== "send") {
    throw new Error("expected a send result");
  }
  const payload = result.payload as {
    deliveryStatus?: string;
    result?: { messageId?: string; meta?: Record<string, unknown> };
  };
  return {
    result,
    details: {
      ...payload.result?.meta,
      messageId: payload.result?.messageId,
    },
  };
}

describe("A2A source custody through native Core delivery and action admission", () => {
  it("uses Core send, then reads only for the attested source", async () => {
    const f = fixture();
    const sent = await sendThroughCore(f.context);
    expect(sent.result.handledBy).toBe("core");
    expect(sent.details).toMatchObject({ readAvailable: true });
    expect(sent.result.payload).toMatchObject({ a2a: { outcome: "completed" } });
    await expect(dispatchChannelMessageAction(f.readContext)).resolves.toMatchObject({
      details: { a2a: { outcome: "completed" } },
    });
    expect(f.methods).toEqual(["SendMessage", "GetTask"]);
    await expect(
      dispatchChannelMessageAction({
        ...f.readContext,
        messageActionSource: { ...f.readContext.messageActionSource!, sessionId: "replacement" },
      }),
    ).rejects.toThrow("exact agent/session");
    expect(f.methods).toEqual(["SendMessage", "GetTask"]);
  });

  it("does not grant a read from ordinary session fields or model parameters", async () => {
    const f = fixture();
    await sendThroughCore(f.context, false);
    await expect(
      dispatchChannelMessageAction({
        ...f.readContext,
        messageActionSource: undefined,
        params: { ...f.readContext.params, messageActionSource: f.readContext.messageActionSource },
      }),
    ).rejects.toThrow("exact agent/session");
    expect(f.methods).toEqual(["SendMessage"]);
  });

  it("honors message_sending cancellation before peer I/O and grants no receipt", async () => {
    const f = fixture();
    f.addSendingHook(() => ({ cancel: true }));
    const result = await sendThroughCore(f.context);
    expect(result.details).not.toMatchObject({ readAvailable: true });
    await expect(dispatchChannelMessageAction(f.readContext)).rejects.toThrow("receipt");
    expect(f.fetch).not.toHaveBeenCalled();
  });

  it("sends the Core policy rewritten content", async () => {
    const f = fixture();
    f.addSendingHook(() => ({ content: "policy rewritten" }));
    await sendThroughCore(f.context);
    const rpc = JSON.parse(String(f.fetch.mock.calls[0]?.[1]?.body));
    expect(rpc.params.message.parts).toEqual([{ text: "policy rewritten" }]);
  });

  it("revokes the earlier receipt after a receiptless adapter send collides", async () => {
    const f = fixture();
    await sendThroughCore(f.context);
    await sendThroughCore(f.context, false);
    await expect(dispatchChannelMessageAction(f.readContext)).rejects.toThrow("receipt");
    expect(f.methods).toEqual(["SendMessage", "SendMessage"]);
  });
});
