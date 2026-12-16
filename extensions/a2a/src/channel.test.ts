import assert from "node:assert/strict";
import { createDeferred } from "openclaw/plugin-sdk/extension-shared";
import { validateJsonSchemaValue } from "openclaw/plugin-sdk/json-schema-runtime";
import * as ssrfRuntime from "openclaw/plugin-sdk/ssrf-runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { a2aChannelPlugin } from "./channel.js";
import { a2aPluginConfigSchema } from "./config-schema.js";
import { clearA2aTaskReadReceipts } from "./task-receipts.js";
import type { A2aCoreConfig, A2aPeerConfig } from "./types.js";

function requestBody(value: unknown): string {
  if (typeof value !== "string") {
    throw new Error("Expected a JSON request string");
  }
  return value;
}

afterEach(() => vi.restoreAllMocks());

function createA2aSendConfig(
  peers: Record<string, A2aPeerConfig> = { hermes: peer },
): A2aCoreConfig {
  return { channels: { a2a: { peers } } };
}

const peer = {
  token: "test-inbound-token",
  url: "https://peer.example.test/a2a/v1",
  outboundToken: "test-outbound-token",
};

function sendParams(assertDirectAdapterHandoff: () => void, to = "hermes", text = "hello") {
  return { cfg: createA2aSendConfig(), accountId: "default", to, text, assertDirectAdapterHandoff };
}

function sender(surface: "preferred" | "legacy") {
  const send =
    surface === "preferred"
      ? a2aChannelPlugin.message?.send?.text
      : a2aChannelPlugin.outbound?.sendText;
  assert(send, `expected ${surface} A2A text sender`);
  return send;
}

function assertConfigAcceptance(value: unknown, expected: boolean, label: string): void {
  const runtime = a2aPluginConfigSchema.runtime;
  assert(runtime, "expected A2A runtime config schema");
  expect(runtime.safeParse(value).success, `${label}: runtime`).toBe(expected);
  const result = validateJsonSchemaValue({
    cacheKey: "a2a.channel.config.runtime-json",
    schema: a2aPluginConfigSchema.schema,
    value,
  });
  expect(result.ok, `${label}: runtime-json`).toBe(expected);
}

describe("A2A channel configuration", () => {
  it("keeps runtime and cold-manifest validation aligned for supported settings", () => {
    assertConfigAcceptance(
      {
        enabled: true,
        allowRawFiles: true,
        advertisedUrl: "https://gateway.example.test",
        replyTimeoutMs: 120_000,
        rateLimitPerMinute: 30,
        exposeAgents: ["assistant"],
        peers: { "hermes.bot-1": peer },
      },
      true,
      "complete channel config",
    );
    expect(a2aPluginConfigSchema.uiHints?.["peers.*.token"]?.sensitive).toBe(true);
    expect(a2aPluginConfigSchema.uiHints?.["peers.*.outboundToken"]?.sensitive).toBe(true);
  });

  it.each([
    ["nonboolean raw files", { allowRawFiles: "true" }],
    ["uppercase peer name", { peers: { Hermes: { token: "test-token" } } }],
    ["invalid peer punctuation", { peers: { "bad/peer": { token: "test-token" } } }],
    ["empty peer token", { peers: { hermes: { token: "" } } }],
    ["missing peer token", { peers: { hermes: { url: "https://peer.example.test" } } }],
    ["empty outbound token", { peers: { hermes: { token: "test", outboundToken: "" } } }],
    ["non-HTTP advertised URL", { advertisedUrl: "ftp://gateway.example.test" }],
    ["non-HTTP peer URL", { peers: { hermes: { token: "test", url: "file:///tmp/peer" } } }],
    ["reply timeout below minimum", { replyTimeoutMs: 4_999 }],
    ["reply timeout above maximum", { replyTimeoutMs: 600_001 }],
    ["negative rate limit", { rateLimitPerMinute: -1 }],
    ["unsupported multiple accounts", { accounts: { work: {} } }],
  ])("rejects %s in every validation surface", (label, value) => {
    assertConfigAcceptance(value, false, label);
  });

  it("exposes only the configured default account and peer-derived sender allowlist", () => {
    const { config } = a2aChannelPlugin;
    const cfg = createA2aSendConfig({
      hermes: { token: "test-hermes-token" },
      crew: { token: "test-crew-token" },
    });

    expect(config.listAccountIds(cfg)).toEqual(["default"]);
    expect(config.resolveAccount(cfg)).toMatchObject({
      accountId: "default",
      enabled: true,
      configured: true,
    });
    expect(config.resolveAllowFrom?.({ cfg, accountId: "default" })).toEqual(["hermes", "crew"]);
    expect(config.listAccountIds({})).toEqual([]);
    expect(config.resolveAccount({ channels: { a2a: {} } }).configured).toBe(false);
  });
});

describe("A2A channel message adapter", () => {
  it("delivers an ordinary text payload through the registered payload sender", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ result: { task: { id: "text-task" } } }));
    const send = a2aChannelPlugin.message?.send?.payload;
    assert(send);
    const handoff = vi.fn();
    const result = await send({ ...sendParams(handoff), payload: { text: "hello" } });
    expect(result.messageId).toBe("text-task");
    expect(handoff).toHaveBeenCalledOnce();
    expect(fetchSpy).toHaveBeenCalledOnce();
    expect(JSON.parse(requestBody(fetchSpy.mock.calls[0]?.[1]?.body))).toMatchObject({
      method: "SendMessage",
      params: { message: { parts: [{ text: "hello" }] } },
    });
  });

  it.each(["preferred", "legacy"] as const)(
    "checks authority after transport preparation through the %s registered send",
    async (surface) => {
      const guardedFetch = ssrfRuntime.fetchWithSsrFGuard;
      const lookupStarted = createDeferred<void>();
      const lookupFinished = createDeferred<Array<{ address: string; family: 4 }>>();
      const lookupFn: NonNullable<Parameters<typeof guardedFetch>[0]["lookupFn"]> = vi.fn(
        async () => {
          lookupStarted.resolve();
          return await lookupFinished.promise;
        },
      );
      vi.spyOn(ssrfRuntime, "fetchWithSsrFGuard").mockImplementationOnce(
        async (params) => await guardedFetch({ ...params, lookupFn }),
      );
      const fetchSpy = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValue(new Response('{"jsonrpc":"2.0","result":{}}'));
      let current = true;
      const assertDirectAdapterHandoff = vi.fn(() => {
        if (!current) {
          throw new Error("source authority revoked");
        }
      });

      const send = sender(surface)(sendParams(assertDirectAdapterHandoff));
      await lookupStarted.promise;
      current = false;
      lookupFinished.resolve([{ address: "93.184.216.34", family: 4 }]);

      await expect(send).rejects.toThrow("source authority revoked");
      expect(lookupFn).toHaveBeenCalledOnce();
      expect(assertDirectAdapterHandoff).toHaveBeenCalledOnce();
      expect(fetchSpy).not.toHaveBeenCalled();
    },
  );

  it("keeps authority current through preferred and legacy registered sends", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) =>
      Response.json({
        jsonrpc: "2.0",
        id: JSON.parse(requestBody(init?.body)).id,
        result: { task: { id: "task-42" } },
      }),
    );

    const adapter = a2aChannelPlugin.message;
    expect(adapter?.durableFinal?.capabilities).toEqual({ text: true, media: true });
    expect(adapter?.send?.media).toBeTypeOf("function");
    const assertDirectAdapterHandoff = vi.fn();

    const result = await sender("preferred")(sendParams(assertDirectAdapterHandoff, "a2a:hermes"));
    expect(fetchSpy).toHaveBeenCalledOnce();
    const [url, request] = fetchSpy.mock.calls[0] ?? [];
    expect(url).toBe("https://peer.example.test/a2a/v1");
    expect(request).toMatchObject({
      headers: { "content-type": "application/json", authorization: "Bearer test-outbound-token" },
      method: "POST",
      redirect: "manual",
      signal: expect.any(AbortSignal),
    });
    assert(typeof request?.body === "string", "expected a serialized A2A request body");
    expect(JSON.parse(request.body)).toEqual({
      jsonrpc: "2.0",
      id: expect.any(String),
      method: "SendMessage",
      params: {
        message: {
          messageId: expect.any(String),
          role: "ROLE_USER",
          contextId: "ctx-oc-hermes",
          parts: [{ text: "hello" }],
        },
        configuration: { returnImmediately: true },
      },
    });
    expect(result).toMatchObject({
      messageId: "task-42",
      receipt: { parts: [expect.objectContaining({ kind: "text", platformMessageId: "task-42" })] },
    });
    expect(assertDirectAdapterHandoff).toHaveBeenCalledOnce();

    const assertLegacyHandoff = vi.fn();
    fetchSpy.mockClear();
    await expect(
      sender("legacy")(sendParams(assertLegacyHandoff, "hermes", "legacy hello")),
    ).resolves.toMatchObject({ channel: "a2a", messageId: "task-42" });
    expect(fetchSpy).toHaveBeenCalledOnce();
    expect(assertLegacyHandoff).toHaveBeenCalledOnce();
  });
});

describe("A2A message tool task results", () => {
  const source = { agentId: "main", sessionKey: "agent:main:fixture", sessionId: "incarnation" };
  const realGuard = ssrfRuntime.fetchWithSsrFGuard;
  beforeEach(() => {
    clearA2aTaskReadReceipts();
    vi.spyOn(ssrfRuntime, "fetchWithSsrFGuard").mockImplementation(async (params) => {
      const guarded = await realGuard(params);
      const body = await guarded.response.json();
      return {
        ...guarded,
        response: Response.json({
          ...body,
          jsonrpc: "2.0",
          id: JSON.parse(requestBody(params.init?.body)).id,
        }),
      };
    });
  });
  const task = (state: string) => ({
    id: "remote-task",
    contextId: "remote-context",
    status: { state },
    artifacts:
      state === "TASK_STATE_COMPLETED"
        ? [{ artifactId: "answer", parts: [{ text: "remote answer" }] }]
        : [],
  });
  const invoke = async (action: "send" | "read", params: Record<string, unknown> = {}) => {
    if (action === "send") {
      const result = await a2aChannelPlugin.message!.send!.text!({
        cfg: createA2aSendConfig(),
        to: "hermes",
        text: typeof params.message === "string" ? params.message : "hello",
        replyToId: typeof params.replyTo === "string" ? params.replyTo : undefined,
        messageActionSource: source,
      });
      return { details: { ok: true, messageId: result.messageId, ...result.meta } };
    }
    return a2aChannelPlugin.actions!.handleAction!({
      action,
      channel: "a2a",
      cfg: createA2aSendConfig(),
      conversationReadOrigin: "direct-operator",
      params: { to: "hermes", messageId: "remote-task", ...params },
    });
  };

  it("sends a file-only message through the message tool using the admitted media reader", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ result: { task: task("TASK_STATE_COMPLETED") } }));
    const readFile = vi.fn(async () => Buffer.from("file bytes"));
    await a2aChannelPlugin.message!.send!.media!({
      cfg: { channels: { a2a: { peers: { hermes: peer }, allowRawFiles: true } } },
      to: "hermes",
      text: "",
      mediaUrl: "/workspace/result.txt",
      messageActionSource: source,
      mediaAccess: { localRoots: ["/workspace"], readFile },
    });
    expect(readFile).toHaveBeenCalledExactlyOnceWith("/workspace/result.txt");
    const request = JSON.parse(requestBody(fetchSpy.mock.calls[0]?.[1]?.body));
    expect(request.params.message.parts).toEqual([
      {
        raw: Buffer.from("file bytes").toString("base64"),
        filename: "result.txt",
        mediaType: "text/plain",
      },
    ]);
    expect(fetchSpy).toHaveBeenCalledOnce();
  });

  it("returns an actionable question and sends its answer on the same remote task", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ result: { task: task("TASK_STATE_INPUT_REQUIRED") } }))
      .mockResolvedValueOnce(Response.json({ result: { task: task("TASK_STATE_COMPLETED") } }));
    expect((await invoke("send")).details).toMatchObject({
      a2a: {
        outcome: "input_required",
        nextAction: { action: "send", channel: "a2a", to: "hermes", replyTo: "remote-task" },
      },
    });
    expect((await invoke("send", { replyTo: "remote-task", message: "EU" })).details).toMatchObject(
      {
        a2a: { outcome: "completed", task: { id: "remote-task" } },
      },
    );
    const request = JSON.parse(requestBody(fetchSpy.mock.calls[1]?.[1]?.body));
    expect(request.params.message).toMatchObject({
      taskId: "remote-task",
      parts: [{ text: "EU" }],
    });
    expect(request.params.message.contextId).toBeUndefined();
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it("refuses a continuation response for a different task", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ result: { task: task("TASK_STATE_INPUT_REQUIRED") } }))
      .mockResolvedValueOnce(
        Response.json({
          result: { task: { ...task("TASK_STATE_COMPLETED"), id: "different-task" } },
        }),
      );
    await invoke("send");
    await expect(invoke("send", { replyTo: "remote-task" })).rejects.toThrow("mismatched A2A task");
  });

  it("returns the remote answer after following an accepted task", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ result: { task: task("TASK_STATE_WORKING") } }))
      .mockResolvedValueOnce(Response.json({ result: task("TASK_STATE_COMPLETED") }));

    const result = await invoke("send");
    expect(result.details).toMatchObject({
      ok: true,
      messageId: "remote-task",
      a2a: { outcome: "completed", task: { artifacts: [{ parts: [{ text: "remote answer" }] }] } },
    });
    expect(
      fetchSpy.mock.calls.map(([, request]) => JSON.parse(requestBody(request?.body)).method),
    ).toEqual(["SendMessage", "GetTask"]);
  });

  it("distinguishes a failed remote task from a failed delivery", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ result: { task: task("TASK_STATE_WORKING") } }))
      .mockResolvedValueOnce(
        Response.json({
          result: {
            ...task("TASK_STATE_FAILED"),
            status: {
              state: "TASK_STATE_FAILED",
              message: { parts: [{ text: "remote inference failed" }] },
            },
          },
        }),
      );

    expect((await invoke("send")).details).toMatchObject({
      ok: true,
      messageId: "remote-task",
      a2a: {
        outcome: "failed",
        task: { status: { message: { parts: [{ text: "remote inference failed" }] } } },
      },
    });
  });

  it("retains the accepted task when result tracking fails without resending", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ result: { task: task("TASK_STATE_WORKING") } }))
      .mockRejectedValueOnce(new Error("network unavailable"));

    expect((await invoke("send")).details).toMatchObject({
      ok: true,
      messageId: "remote-task",
      a2a: { outcome: "pending", tracking: "interrupted", task: { id: "remote-task" } },
    });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it("reads a known remote task without starting new work", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ result: task("TASK_STATE_COMPLETED") }));

    expect((await invoke("read")).details).toMatchObject({
      a2a: { outcome: "completed", task: { id: "remote-task" } },
    });
    expect(fetchSpy).toHaveBeenCalledOnce();
    expect(JSON.parse(requestBody(fetchSpy.mock.calls[0]?.[1]?.body))).toMatchObject({
      method: "GetTask",
      params: { id: "remote-task" },
    });
  });

  it.each([
    ["TASK_STATE_INPUT_REQUIRED", "input_required"],
    ["TASK_STATE_AUTH_REQUIRED", "auth_required"],
    ["TASK_STATE_REJECTED", "rejected"],
    ["TASK_STATE_CANCELED", "canceled"],
  ])("returns %s without polling for an impossible completion", async (state, outcome) => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ result: { task: task(state) } }));
    expect((await invoke("send")).details).toMatchObject({ ok: true, a2a: { outcome } });
    expect(fetchSpy).toHaveBeenCalledOnce();
  });

  it("returns a direct message response without task polling", async () => {
    const message = { messageId: "direct-answer", role: "ROLE_AGENT", parts: [{ text: "answer" }] };
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ result: { message } }));
    expect((await invoke("send")).details).toMatchObject({
      ok: true,
      messageId: "direct-answer",
      a2a: { outcome: "completed", message },
    });
    expect(fetchSpy).toHaveBeenCalledOnce();
  });

  it("does not replace the accepted task with a mismatched polling result", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ result: { task: task("TASK_STATE_WORKING") } }))
      .mockResolvedValueOnce(
        Response.json({ result: { ...task("TASK_STATE_COMPLETED"), id: "wrong-task" } }),
      );
    expect((await invoke("send")).details).toMatchObject({
      ok: true,
      messageId: "remote-task",
      a2a: {
        tracking: "interrupted",
        task: { id: "remote-task" },
        nextAction: { action: "read", messageId: "remote-task" },
      },
    });
  });
});
