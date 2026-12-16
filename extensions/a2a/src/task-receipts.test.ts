import { createServer } from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { a2aMessageActions } from "./message-actions.js";
import { sendA2aChannelFiles } from "./outbound-files.js";
import { getA2aRemoteTask, sendA2aChannelText, type A2aPeerRequest } from "./outbound.js";
import { clearA2aTaskReadReceipts, pruneTaskReceipts } from "./task-receipts.js";

const source = JSON.stringify(["main", "agent:main:fixture", "incarnation"]);
const task = {
  id: "task-1",
  contextId: "ctx-1",
  status: { state: "TASK_STATE_COMPLETED" },
  artifacts: [{ artifactId: "answer", parts: [{ text: "private answer" }] }],
};
const cfg = {
  channels: {
    a2a: {
      enabled: true,
      peers: {
        hermes: {
          token: "inbound",
          outboundToken: "credential",
          url: "https://hermes.example/a2a/v1",
        },
        other: {
          token: "inbound",
          outboundToken: "credential",
          url: "https://hermes.example/a2a/v1",
        },
      },
    },
  },
};
const request: A2aPeerRequest = { cfg, to: "hermes", receiptSource: source };
function reply(body: BodyInit | null | undefined, result: unknown) {
  const rpc = JSON.parse(String(body));
  return Response.json({ jsonrpc: "2.0", id: rpc.id, result });
}
function peer() {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
    const rpc = JSON.parse(String(init?.body));
    return reply(init?.body, rpc.method === "SendMessage" ? { task } : task);
  });
}
const send = (params = request) => sendA2aChannelText({ ...params, text: "request" });
const read = (params = request) => getA2aRemoteTask({ ...params, taskId: task.id });
beforeEach(() => clearA2aTaskReadReceipts());
afterEach(() => {
  clearA2aTaskReadReceipts();
  vi.restoreAllMocks();
});

describe("A2A source receipt admission at the transport boundary", () => {
  it("admits an owned task and correlates its response", async () => {
    const fetch = peer();
    await expect(send()).resolves.toMatchObject({ readAvailable: true });
    await expect(read()).resolves.toMatchObject(task);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(fetch.mock.lastCall?.[1]?.body)).params).toEqual({
      id: task.id,
      historyLength: 0,
    });
  });

  it.each([
    ["missing", undefined],
    ["agent", JSON.stringify(["other", "agent:main:fixture", "incarnation"])],
    ["session", JSON.stringify(["main", "agent:main:other", "incarnation"])],
    ["incarnation", JSON.stringify(["main", "agent:main:fixture", "replacement"])],
  ])("rejects %s source before provider I/O", async (_label, receiptSource) => {
    const fetch = peer();
    await send();
    fetch.mockClear();
    await expect(read({ ...request, receiptSource })).rejects.toThrow("exact agent/session");
    await expect(
      sendA2aChannelText({ ...request, receiptSource, text: "EU", taskId: task.id }),
    ).rejects.toThrow("exact agent/session");
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(["account", "peer", "endpoint", "credential"])(
    "rejects changed %s before provider I/O",
    async (dimension) => {
      const fetch = peer();
      await send();
      fetch.mockClear();
      const changed = structuredClone(request);
      if (dimension === "account") changed.accountId = "other";
      if (dimension === "peer") changed.to = "other";
      if (dimension === "endpoint")
        changed.cfg.channels!.a2a!.peers!.hermes.url = "https://other.example/a2a";
      if (dimension === "credential")
        changed.cfg.channels!.a2a!.peers!.hermes.outboundToken = "rotated";
      await expect(read(changed)).rejects.toThrow();
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it("does not trust model-supplied identity or ordinary context IDs", async () => {
    const fetch = peer();
    await send();
    fetch.mockClear();
    await expect(
      a2aMessageActions.handleAction!({
        channel: "a2a",
        action: "read",
        cfg,
        agentId: "main",
        sessionKey: "agent:main:fixture",
        sessionId: "incarnation",
        params: {
          to: "hermes",
          messageId: task.id,
          receiptSource: source,
          messageActionSource: {
            agentId: "main",
            sessionKey: "agent:main:fixture",
            sessionId: "incarnation",
          },
          conversationReadOrigin: "direct-operator",
        },
      }),
    ).rejects.toThrow("exact agent/session");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("checks continuation authority before reading a file", async () => {
    const fetch = peer();
    const readFile = vi.fn(async () => Buffer.from("private"));
    await expect(
      sendA2aChannelFiles({
        ...request,
        text: "",
        taskId: task.id,
        mediaUrls: ["/workspace/private.txt"],
        mediaAccess: { localRoots: ["/workspace"], readFile },
      }),
    ).rejects.toThrow("exact agent/session");
    expect(readFile).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    ["success", 86_400_000, false],
    ["error", 86_400_000, false],
    ["success", 86_400_001, false],
    ["error", 86_400_001, false],
    ["success", 86_400_001, true],
    ["error", 86_400_001, true],
  ] as const)(
    "preserves an admitted %s at elapsed %s (pruned: %s)",
    async (outcome, elapsed, prune) => {
      const fetch = peer();
      const now = Date.now();
      vi.spyOn(Date, "now").mockReturnValue(now);
      await send();
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let entered!: () => void;
      const dispatched = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const failure = new Error("original transport failure");
      fetch.mockImplementationOnce(async (_url, init) => {
        entered();
        await gate;
        if (outcome === "error") throw failure;
        return reply(init?.body, task);
      });
      const pending = read();
      const settled =
        outcome === "success"
          ? expect(pending).resolves.toMatchObject(task)
          : expect(pending).rejects.toBe(failure);
      await dispatched;
      vi.spyOn(Date, "now").mockReturnValue(now + elapsed);
      if (prune) pruneTaskReceipts();
      release();
      await settled;
      fetch.mockClear();
      await expect(read()).rejects.toThrow("expired");
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it.each(["id", "contextId", "rpc"])("rejects mismatched %s in read responses", async (field) => {
    const fetch = peer();
    await send();
    fetch.mockImplementationOnce(async (_url, init) =>
      field === "rpc"
        ? Response.json({ jsonrpc: "2.0", id: "wrong", result: task })
        : reply(init?.body, { ...task, [field]: "wrong" }),
    );
    await expect(read()).rejects.toThrow(/mismatched|uncorrelated/);
  });

  it("revokes both sources when a peer reassigns a live task ID", async () => {
    const fetch = peer();
    await send();
    await expect(send({ ...request, receiptSource: "other-source" })).resolves.toMatchObject({
      readAvailable: false,
      a2a: { task: undefined, tracking: "unavailable" },
    });
    fetch.mockClear();
    await expect(read()).rejects.toThrow("receipt");
    await expect(read({ ...request, receiptSource: "other-source" })).rejects.toThrow("receipt");
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(["shutdown", "replacement"])(
    "cancels a pending read on %s even after receipt pruning",
    async (event) => {
      const fetch = peer();
      const now = Date.now();
      vi.spyOn(Date, "now").mockReturnValue(now);
      await send();
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let entered!: () => void;
      const dispatched = new Promise<void>((resolve) => {
        entered = resolve;
      });
      fetch.mockImplementationOnce(async (_url, init) => {
        entered();
        await gate;
        return reply(init?.body, task);
      });
      const pending = expect(read()).rejects.toThrow("cancelled");
      await dispatched;
      vi.spyOn(Date, "now").mockReturnValue(now + 86_400_001);
      pruneTaskReceipts();
      if (event === "shutdown") clearA2aTaskReadReceipts();
      else await send({ ...request, receiptSource: "replacement-source" });
      release();
      await pending;
    },
  );

  it("does not perform provider I/O after abort or host authority loss", async () => {
    const fetch = peer();
    await send();
    fetch.mockClear();
    await expect(
      read({ ...request, abortSignal: AbortSignal.abort(new Error("aborted")) }),
    ).rejects.toThrow("aborted");
    await expect(
      read({
        ...request,
        assertDirectAdapterHandoff: () => {
          throw new Error("revoked");
        },
      }),
    ).rejects.toThrow("revoked");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("keeps explicit operator reconciliation available after restart without minting source receipts", async () => {
    const fetch = peer();
    await send();
    clearA2aTaskReadReceipts();
    await expect(read()).rejects.toThrow("restarted");
    await expect(
      read({ ...request, receiptSource: undefined, directOperator: true }),
    ).resolves.toMatchObject(task);
    await expect(read()).rejects.toThrow("receipt");
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each(["uncorrelated", "ambiguous"])("does not retry a %s method rejection", async (mode) => {
    const fetch = peer();
    fetch.mockImplementationOnce(async (_url, init) =>
      Response.json({
        jsonrpc: "2.0",
        id: mode === "uncorrelated" ? "wrong" : JSON.parse(String(init?.body)).id,
        error: { code: -32601, message: "unavailable" },
        ...(mode === "ambiguous" ? { result: { task } } : {}),
      }),
    );
    await expect(send()).rejects.toThrow();
    expect(fetch).toHaveBeenCalledOnce();
  });
  it.each(["malformed-context", "wrong-rpc", "receiptless"])(
    "revokes prior authority on an unsafe %s send result",
    async (mode) => {
      const fetch = peer();
      await send();
      if (mode === "malformed-context")
        fetch.mockImplementationOnce(async (_url, init) =>
          reply(init?.body, { task: { ...task, contextId: 7 } }),
        );
      if (mode === "wrong-rpc")
        fetch.mockImplementationOnce(async () =>
          Response.json({ jsonrpc: "2.0", id: "wrong", result: { task } }),
        );
      if (mode === "receiptless") await send({ ...request, receiptSource: undefined });
      else await expect(send()).rejects.toThrow();
      fetch.mockClear();
      await expect(read()).rejects.toThrow("receipt");
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it("rejects an oversized context without retaining read authority", async () => {
    const fetch = peer();
    fetch.mockImplementationOnce(async (_url, init) =>
      reply(init?.body, { task: { ...task, contextId: "x".repeat(513) } }),
    );
    await expect(send()).resolves.toMatchObject({
      readAvailable: false,
      a2a: { task: undefined, tracking: "unavailable" },
    });
    fetch.mockClear();
    await expect(read()).rejects.toThrow("receipt");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("does not grant a late send receipt after channel shutdown", async () => {
    const fetch = peer();
    fetch.mockImplementationOnce(async (_url, init) => {
      clearA2aTaskReadReceipts();
      return reply(init?.body, { task });
    });
    await expect(send()).resolves.toMatchObject({
      readAvailable: false,
      a2a: { task: undefined, tracking: "unavailable" },
    });
    fetch.mockClear();
    await expect(read()).rejects.toThrow("receipt");
    expect(fetch).not.toHaveBeenCalled();
  });
  it("uses correlated version fallback with a real legacy HTTP peer", async () => {
    const methods: string[] = [];
    let contextId = "";
    const server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const rpc = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      methods.push(rpc.method);
      res.setHeader("content-type", "application/json");
      if (req.headers["a2a-version"] === "1.0") {
        res.writeHead(400).end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: rpc.id,
            error: { code: -32009, message: "Unsupported version" },
          }),
        );
        return;
      }
      if (rpc.method === "message/send") {
        expect(rpc.params.message).toMatchObject({
          kind: "message",
          role: "user",
          parts: [{ kind: "text", text: "request" }],
        });
        contextId = rpc.params.message.contextId;
      } else expect(rpc.params).toEqual({ id: task.id, historyLength: 0 });
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: rpc.id,
          result: { ...task, kind: "task", contextId, status: { state: "completed" } },
        }),
      );
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Peer did not bind");
      const configured = structuredClone(request);
      configured.cfg.channels!.a2a!.peers!.hermes.url = `http://127.0.0.1:${address.port}/a2a`;
      await expect(send(configured)).resolves.toMatchObject({
        readAvailable: true,
        a2a: { outcome: "completed" },
      });
      await expect(read(configured)).resolves.toMatchObject({
        id: task.id,
        status: { state: "TASK_STATE_COMPLETED" },
      });
      expect(methods).toEqual(["SendMessage", "message/send", "GetTask", "tasks/get"]);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  });
});
