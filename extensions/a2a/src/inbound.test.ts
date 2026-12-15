import {
  createPluginRuntimeMock,
  createTestRegistry,
  setActivePluginRegistry,
} from "openclaw/plugin-sdk/channel-test-helpers";
import { setReplyPayloadMetadata } from "openclaw/plugin-sdk/reply-payload-testing";
import { createReplyDispatcher } from "openclaw/plugin-sdk/reply-runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveA2aChannelAccount } from "./accounts.js";
import { a2aChannelPlugin } from "./channel.js";
import { dispatchA2aInbound } from "./inbound.js";
import { bindA2aQuestionTaskStore } from "./question-delivery.js";
import { A2aTaskStore } from "./task-store.js";
import { createTerminalStoreFixture } from "./task-store.test-support.js";

type InboundParams = Parameters<typeof dispatchA2aInbound>[0];
type InboundTurn = Parameters<InboundParams["channelRuntime"]["inbound"]["dispatch"]>[0];
function dispatched(turn: InboundTurn, deferred?: "steer" | "followup") {
  return {
    admission: { kind: "dispatch" as const },
    dispatched: true,
    ctxPayload: turn.ctxPayload,
    routeSessionKey: turn.route.sessionKey,
    dispatchResult: {
      ...createA2aDispatchResult(),
      ...(deferred ? { deferredToActiveRun: deferred } : {}),
    },
  };
}

function createA2aDispatchResult() {
  return { queuedFinal: false, counts: { tool: 0, block: 0, final: 0 } };
}

const stores: A2aTaskStore[] = [];
afterEach(async () => {
  for (const store of stores.splice(0)) {
    await store.stop();
  }
  setActivePluginRegistry(createTestRegistry());
});

const registerChannel = () =>
  setActivePluginRegistry(
    createTestRegistry([{ pluginId: "a2a", plugin: a2aChannelPlugin, source: "test" }]),
  );

async function createA2aInboundFixture(peerName = "hermes") {
  const runtime = createPluginRuntimeMock();
  const durable = createTerminalStoreFixture();
  const store = new A2aTaskStore(durable, durable.active);
  stores.push(store);
  const task = await store.create("ctx-inbound", peerName, "incoming-message");
  store.start(task.id);
  const account = resolveA2aChannelAccount({
    cfg: { channels: { a2a: { peers: { hermes: { token: "test-token" } } } } },
  });
  const params = {
    account,
    config: {},
    channelRuntime: runtime.channel,
    events: runtime.events,
    publishReplyMedia: vi.fn(async () => [] as import("./protocol.js").A2aFilePart[]),
    store,
    taskId: task.id,
    contextId: task.contextId,
    messageId: "incoming-message",
    peerName,
    text: "hello from an external agent",
  };
  return {
    store,
    task,
    params,
    events: runtime.events,
    dispatch: vi.mocked(runtime.channel.inbound.dispatch),
    reply: vi.mocked(runtime.channel.reply.dispatchReplyWithBufferedBlockDispatcher),
    run: (overrides: Partial<InboundParams> = {}) =>
      dispatchA2aInbound({ ...params, ...overrides }),
  };
}

let fixture: Awaited<ReturnType<typeof createA2aInboundFixture>>;
beforeEach(async () => {
  fixture = await createA2aInboundFixture();
});

describe("A2A channel inbound dispatch", () => {
  it("includes hosted file parts in the completed task alongside reply text", async () => {
    const part = {
      url: "https://gateway.example/a2a/v1?file=reply",
      filename: "result.txt",
      mediaType: "text/plain",
    };
    fixture.params.publishReplyMedia.mockResolvedValue([part]);
    const payload = { text: "Result", mediaUrl: "/workspace/result.txt" };
    fixture.dispatch.mockImplementation(async (turn) => {
      await turn.delivery.deliver(payload, { kind: "final" });
      return dispatched(turn);
    });
    await fixture.run();
    expect(fixture.task.artifacts).toMatchObject([{ parts: [{ text: "Result" }, part] }]);
    expect(fixture.params.publishReplyMedia).toHaveBeenCalledOnce();
  });

  it("collects every final payload before completing a multi-file response", async () => {
    const first = { text: "First", mediaUrl: "/workspace/first.txt" };
    const second = { text: "Second", mediaUrl: "/workspace/second.txt" };
    fixture.dispatch.mockImplementation(async (turn) => {
      await turn.delivery.deliver(first, { kind: "final" });
      expect(fixture.task.status.state).toBe("TASK_STATE_WORKING");
      await turn.delivery.deliver(second, { kind: "final" });
      return dispatched(turn);
    });
    await fixture.run();
    expect(fixture.params.publishReplyMedia).toHaveBeenCalledExactlyOnceWith(
      [first, second],
      "main",
      expect.any(AbortSignal),
    );
    expect(fixture.task.artifacts).toMatchObject([{ parts: [{ text: "First\n\nSecond" }] }]);
  });

  it("retains terminal media delivered through the native block dispatcher", async () => {
    registerChannel();
    const part = { url: "https://gateway.example/a2a/v1?file=media", filename: "result.txt" };
    fixture.params.publishReplyMedia.mockResolvedValue([part]);
    fixture.reply.mockImplementation(async (turn) => {
      const dispatcher = createReplyDispatcher(turn.dispatcherOptions);
      dispatcher.sendBlockReply({ text: "Result", mediaUrl: "/workspace/result.txt" });
      dispatcher.markComplete();
      await dispatcher.waitForIdle();
      return { queuedFinal: false, counts: dispatcher.getQueuedCounts() };
    });
    await fixture.run();
    expect(fixture.task.artifacts).toMatchObject([{ parts: [{ text: "Result" }, part] }]);
    expect(fixture.params.publishReplyMedia).toHaveBeenCalledWith(
      [expect.objectContaining({ mediaUrl: "/workspace/result.txt" })],
      "main",
      expect.any(AbortSignal),
    );
  });

  it("retains files from a queued completion batch", async () => {
    fixture.dispatch.mockImplementation(async (turn) => dispatched(turn, "followup"));
    await fixture.run();
    const delivery = fixture.dispatch.mock.calls[0]![0].replyOptions?.onQueuedFollowupReplyBatch;
    expect(fixture.task.status.state).toBe("TASK_STATE_WORKING");
    await delivery?.({
      kind: "queued-followup",
      runId: "queued-media",
      originatingChannel: "a2a",
      payloads: [{ text: "Queued file", mediaUrl: "/workspace/result.txt" }],
      completion: { kind: "completed" },
    });
    expect(fixture.task.artifacts).toMatchObject([{ parts: [{ text: "Queued file" }] }]);
    expect(fixture.params.publishReplyMedia).toHaveBeenCalledWith(
      [expect.objectContaining({ mediaUrl: "/workspace/result.txt" })],
      "main",
      expect.any(AbortSignal),
    );
  });

  it("stages incoming file bytes through the native media store before agent dispatch", async () => {
    const save = vi.mocked(fixture.params.channelRuntime.media.saveMediaBuffer);
    save.mockResolvedValue({
      id: "file-id",
      path: "/tmp/a2a-file.txt",
      size: 4,
      contentType: "text/plain",
    });
    fixture.dispatch.mockImplementation(async (turn) => {
      expect(turn.ctxPayload.media).toMatchObject([
        { path: "/tmp/a2a-file.txt", contentType: "text/plain", fileName: "report.txt" },
      ]);
      return dispatched(turn);
    });
    await fixture.run({
      files: [{ raw: "ZmlsZQ==", filename: "report.txt", mediaType: "text/plain" }],
    });
    expect(save).toHaveBeenCalledOnce();
    expect(save.mock.calls[0]?.[0]).toEqual(Buffer.from("file"));
  });

  it("projects only the owned run's pending approvals and removes its event listener", async () => {
    type Listener = Parameters<NonNullable<InboundParams["events"]>["onAgentEvent"]>[0];
    let listener: Listener | undefined;
    const unsubscribe = vi.fn();
    vi.mocked(fixture.events.onAgentEvent).mockImplementation((next) => {
      listener = next;
      return unsubscribe;
    });
    const emit = (runId: string, phase: string, approvalId: string) =>
      listener?.({
        runId,
        stream: "lifecycle",
        seq: 1,
        ts: Date.now(),
        data: { phase, approvalId },
      });
    fixture.dispatch.mockImplementation(async (turn) => {
      turn.replyOptions?.onPreparedAgentRunStart?.({
        runId: "approval-run",
        transcriptStart: null,
      });
      emit("foreign-run", "waiting-approval", "foreign");
      expect(fixture.task.status.state).toBe("TASK_STATE_WORKING");
      emit("approval-run", "waiting-approval", "approval-one");
      expect(fixture.task.status).toMatchObject({
        state: "TASK_STATE_AUTH_REQUIRED",
        message: { messageId: "approval-one" },
      });
      emit("approval-run", "waiting-approval", "approval-two");
      emit("approval-run", "approval-resolved", "approval-one");
      expect(fixture.task.status).toMatchObject({
        state: "TASK_STATE_AUTH_REQUIRED",
        message: { messageId: "approval-two" },
      });
      emit("foreign-run", "approval-resolved", "approval-two");
      expect(fixture.task.status.state).toBe("TASK_STATE_AUTH_REQUIRED");
      emit("approval-run", "approval-resolved", "approval-two");
      expect(fixture.task.status.state).toBe("TASK_STATE_WORKING");
      await turn.delivery.deliver({ text: "approved result" }, { kind: "final" });
      return dispatched(turn);
    });
    await fixture.run();
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(fixture.task.status.state).toBe("TASK_STATE_COMPLETED");
  });

  it("observes approvals after a queued dispatch returns until its source finishes", async () => {
    let listener: Parameters<InboundParams["events"]["onAgentEvent"]>[0] | undefined;
    const unsubscribe = vi.fn();
    vi.mocked(fixture.events.onAgentEvent).mockImplementation((next) => {
      listener = next;
      return unsubscribe;
    });
    fixture.dispatch.mockImplementation(async (turn) => dispatched(turn, "followup"));
    await fixture.run();
    const turn = fixture.dispatch.mock.calls[0]![0];
    turn.replyOptions?.onPreparedAgentRunStart?.({
      runId: "queued-approval",
      transcriptStart: null,
    });
    listener?.({
      runId: "queued-approval",
      stream: "lifecycle",
      seq: 1,
      ts: Date.now(),
      data: { phase: "waiting-approval", approvalId: "queued-approval-id" },
    });
    expect(fixture.task.status.state).toBe("TASK_STATE_AUTH_REQUIRED");
    await turn.replyOptions?.onQueuedFollowupReplyBatch?.({
      kind: "queued-followup",
      runId: "queued-approval",
      originatingChannel: "a2a",
      payloads: [{ text: "done" }],
      completion: { kind: "completed" },
    });
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(fixture.task.status.state).toBe("TASK_STATE_COMPLETED");
  });

  it("confirms cancellation only after the active dispatch stops and preserves sibling tasks", async () => {
    const stopped = Promise.withResolvers<void>();
    let activeTurn: InboundTurn | undefined;
    fixture.dispatch.mockImplementation(async (turn) => {
      activeTurn = turn;
      await stopped.promise;
      await turn.delivery.deliver({ text: "late final" }, { kind: "final" });
      return dispatched(turn);
    });
    const running = fixture.run();
    await vi.waitFor(() => expect(activeTurn).toBeDefined());
    const other = await fixture.store.create(fixture.task.contextId, "hermes", "other-active");
    fixture.store.start(other.id);
    await expect(fixture.store.cancel(fixture.task.id, "other-peer")).rejects.toMatchObject({
      code: -32001,
    });
    expect(activeTurn!.replyOptions?.abortSignal?.aborted).toBe(false);
    const cancellation = fixture.store.cancel(fixture.task.id, "hermes");
    const repeated = fixture.store.cancel(fixture.task.id, "hermes");
    await vi.waitFor(() => expect(activeTurn!.replyOptions?.abortSignal?.aborted).toBe(true));
    await activeTurn!.replyOptions?.turnAdoptionLifecycle?.onSettled?.();
    await fixture.store.fail(fixture.task.id, "abort surfaced as failure");
    expect(fixture.task.status.state).toBe("TASK_STATE_WORKING");
    expect(other.status.state).toBe("TASK_STATE_WORKING");
    stopped.resolve();
    await running;
    await expect(cancellation).resolves.toMatchObject({
      status: { state: "TASK_STATE_CANCELED" },
      artifacts: [],
    });
    await expect(repeated).resolves.toBe(fixture.task);
    expect(
      (await fixture.store.create(fixture.task.contextId, "hermes", "incoming-message")).id,
    ).toBe(fixture.task.id);
    await expect(fixture.store.cancel(fixture.task.id, "hermes")).rejects.toMatchObject({
      code: -32002,
    });
  });

  it("waits for the queued source to settle before confirming its cancellation", async () => {
    fixture.dispatch.mockImplementation(async (turn) => dispatched(turn, "followup"));
    await fixture.run();
    const turn = fixture.dispatch.mock.calls[0]![0];
    const cancellation = fixture.store.cancel(fixture.task.id, "hermes");
    await vi.waitFor(() => expect(turn.replyOptions?.abortSignal?.aborted).toBe(true));
    expect(fixture.task.status.state).toBe("TASK_STATE_WORKING");
    await turn.replyOptions?.turnAdoptionLifecycle?.onSettled?.();
    await expect(cancellation).resolves.toMatchObject({ status: { state: "TASK_STATE_CANCELED" } });
  });

  it("refuses cancellation after the runtime retires the source's cancellation handle", async () => {
    fixture.dispatch.mockImplementation(async (turn) => dispatched(turn, "followup"));
    await fixture.run();
    const turn = fixture.dispatch.mock.calls[0]![0];
    turn.replyOptions?.turnAdoptionLifecycle?.onCancellationRetired?.();
    await expect(fixture.store.cancel(fixture.task.id, "hermes")).rejects.toMatchObject({
      code: -32002,
    });
    expect(turn.replyOptions?.abortSignal?.aborted).toBe(false);
    expect(fixture.task.status.state).toBe("TASK_STATE_WORKING");
    await turn.replyOptions?.turnAdoptionLifecycle?.onSettled?.();
  });

  it("does not confirm a pending cancellation after the source joins work it cannot stop", async () => {
    fixture.dispatch.mockImplementation(async (turn) => dispatched(turn, "followup"));
    await fixture.run();
    const turn = fixture.dispatch.mock.calls[0]![0];
    const cancellation = fixture.store.cancel(fixture.task.id, "hermes");
    const denied = expect(cancellation).rejects.toMatchObject({ code: -32002 });
    await vi.waitFor(() => expect(turn.replyOptions?.abortSignal?.aborted).toBe(true));
    turn.replyOptions?.turnAdoptionLifecycle?.onCancellationRetired?.();
    await turn.replyOptions?.onQueuedFollowupReplyBatch?.({
      kind: "queued-followup",
      runId: "shared-run",
      originatingChannel: "a2a",
      payloads: [{ text: "Shared run completed" }],
      completion: { kind: "completed" },
    });
    await turn.replyOptions?.turnAdoptionLifecycle?.onSettled?.();
    await denied;
    expect(fixture.task.status.state).toBe("TASK_STATE_COMPLETED");
    expect(fixture.task.artifacts[0]?.parts).toEqual([{ text: "Shared run completed" }]);
  });

  it("publishes a queued native question on its originating task", async () => {
    const release = bindA2aQuestionTaskStore("default", fixture.store);
    try {
      fixture.dispatch.mockImplementation(async (turn) => dispatched(turn, "followup"));
      await fixture.run();
      const other = await fixture.store.create(fixture.task.contextId, "hermes", "other-task");
      fixture.store.start(other.id);
      const turn = fixture.dispatch.mock.calls[0]![0];
      const deliver = turn.replyOptions?.onQueuedFollowupReplyBatch;
      await deliver?.({
        kind: "queued-followup",
        runId: "queued-question-run",
        originatingChannel: "a2a",
        payloads: [
          {
            text: "Choose a region",
            channelData: {
              askUser: { questionId: "ask_0123456789abcdef0123456789abcdef", kind: "input" },
            },
          },
        ],
        completion: { kind: "progress", toolResult: true },
      });
      expect(fixture.task.status).toMatchObject({
        state: "TASK_STATE_INPUT_REQUIRED",
        message: { parts: [{ text: "Choose a region" }] },
      });
      expect(other.status.state).toBe("TASK_STATE_WORKING");
      await deliver?.({
        kind: "queued-followup",
        runId: "queued-question-run",
        originatingChannel: "a2a",
        payloads: [{ text: "Answer received" }],
        completion: { kind: "completed" },
      });
      expect(fixture.task.status.state).toBe("TASK_STATE_COMPLETED");
    } finally {
      release();
    }
  });

  it("publishes a native question delivered through the tool reply dispatcher", async () => {
    registerChannel();
    const release = bindA2aQuestionTaskStore("default", fixture.store);
    try {
      fixture.reply.mockImplementation(async (turn) => {
        const dispatcher = createReplyDispatcher(turn.dispatcherOptions);
        dispatcher.sendToolResult({
          text: "Choose a region",
          channelData: {
            askUser: { questionId: "ask_0123456789abcdef0123456789abcdef", kind: "input" },
          },
        });
        await dispatcher.waitForIdle();
        expect(fixture.task.status).toMatchObject({
          state: "TASK_STATE_INPUT_REQUIRED",
          message: { parts: [{ text: "Choose a region" }] },
        });
        dispatcher.sendFinalReply({ text: "Answer received" });
        dispatcher.markComplete();
        await dispatcher.waitForIdle();
        return { queuedFinal: true, counts: dispatcher.getQueuedCounts() };
      });
      await fixture.run();
      expect(fixture.task.status.state).toBe("TASK_STATE_COMPLETED");
    } finally {
      release();
    }
  });

  it("rejects peer slash commands before dispatch even with a command allowlist", async () => {
    await fixture.run({
      text: "  / custom-command",
      config: { commands: { allowFrom: { "*": ["*"] } } },
    });

    expect(fixture.task.status).toMatchObject({
      state: "TASK_STATE_REJECTED",
      message: { parts: [{ text: expect.stringContaining("only users") }] },
    });
    expect(fixture.dispatch).not.toHaveBeenCalled();
  });

  it("publishes queued previews and forwards only new partial replies to a steered task", async () => {
    const steered = await fixture.store.create(fixture.task.contextId, "hermes", "preview-steered");
    fixture.store.start(steered.id);
    fixture.dispatch
      .mockImplementationOnce(async (turn) => dispatched(turn, "followup"))
      .mockImplementationOnce(async (turn) => dispatched(turn, "steer"));
    await fixture.run();
    const options = fixture.dispatch.mock.calls[0]![0].replyOptions!;
    const delivery = options.onQueuedFollowupReplyBatch!;
    options.onPreparedAgentRunStart?.({ runId: "preview-queued", transcriptStart: null });
    try {
      await delivery.onPartialReply?.({ text: "before steering" });
      expect(fixture.store.snapshot(fixture.task).artifacts[0]?.parts).toEqual([
        { text: "before steering" },
      ]);
      await fixture.run({ taskId: steered.id, messageId: "preview-steered" });
      expect(fixture.store.snapshot(steered).artifacts).toEqual([]);
      await delivery.onPartialReply?.({ text: "after steering" });
      expect(fixture.store.snapshot(steered).artifacts[0]?.parts).toEqual([
        { text: "after steering" },
      ]);
      expect(fixture.task.artifacts).toEqual([]);
      expect(steered.artifacts).toEqual([]);
    } finally {
      await delivery({
        kind: "queued-followup",
        runId: "preview-queued",
        originatingChannel: "a2a",
        payloads: [{ text: "final" }],
        completion: { kind: "completed" },
      });
    }
    await delivery.onPartialReply?.({ text: "late" });
    expect(fixture.store.snapshot(fixture.task).artifacts[0]?.parts).toEqual([{ text: "final" }]);
  });

  it("publishes answer previews without exposing reasoning or persisting provisional text", async () => {
    registerChannel();
    fixture.reply.mockImplementation(async (turn) => {
      await turn.replyOptions?.onPartialReply?.({ text: "visible progress" });
      expect(fixture.store.snapshot(fixture.task).artifacts[0]?.parts).toEqual([
        { text: "visible progress" },
      ]);
      expect(fixture.task.artifacts).toEqual([]);
      await turn.replyOptions?.onReasoningStream?.({
        text: "private reasoning",
        isReasoning: true,
      });
      expect(fixture.store.snapshot(fixture.task).artifacts[0]?.parts).toEqual([
        { text: "visible progress" },
      ]);
      return createA2aDispatchResult();
    });
    await fixture.run();
    expect(fixture.store.snapshot(fixture.task).artifacts).toEqual([]);
  });

  it("ignores non-final replies and supplemental notices before completing with the answer", async () => {
    registerChannel();
    fixture.reply.mockImplementation(async (turn) => {
      expect(turn.ctx).toMatchObject({
        BodyForAgent: fixture.params.text,
        CommandAuthorized: false,
        CommandInterpretationSuppressed: true,
      });
      const dispatcher = createReplyDispatcher(turn.dispatcherOptions);
      dispatcher.sendBlockReply({ text: "preview" });
      dispatcher.sendFinalReply({ text: "fallback notice", isFallbackNotice: true });
      dispatcher.sendFinalReply({ text: "thinking level clamped", isStatusNotice: true });
      dispatcher.sendFinalReply(
        setReplyPayloadMetadata({ text: "Gateway restarting" }, { hostNotice: true }),
      );
      await dispatcher.waitForIdle();
      expect(fixture.task.status.state).toBe("TASK_STATE_WORKING");
      dispatcher.sendFinalReply({ text: "agent answer" });
      dispatcher.markComplete();
      await dispatcher.waitForIdle();
      return { queuedFinal: true, counts: dispatcher.getQueuedCounts() };
    });

    await fixture.run();
    expect(fixture.task).toMatchObject({
      contextId: "ctx-inbound",
      status: { state: "TASK_STATE_COMPLETED" },
      artifacts: [{ parts: [{ text: "agent answer" }] }],
    });
  });

  it.each([false, true])(
    "records a prompt-free task failure without sending an error message (queued: %s)",
    async (queued) => {
      registerChannel();
      fixture.reply.mockImplementation(async (turn) => {
        if (queued) {
          return { ...createA2aDispatchResult(), deferredToActiveRun: "followup" };
        }
        turn.replyOptions?.onAgentRunTerminalOutcome?.("failed");
        await fixture.store.wait(fixture.task, 0);
        const dispatcher = createReplyDispatcher(turn.dispatcherOptions);
        dispatcher.sendFinalReply({ text: "private prompt in provider error", isError: true });
        dispatcher.markComplete();
        await dispatcher.waitForIdle();
        return createA2aDispatchResult();
      });
      await fixture.run();
      if (queued) {
        expect(fixture.task.status.state).toBe("TASK_STATE_WORKING");
        const turn = fixture.dispatch.mock.calls[0]![0];
        turn.replyOptions?.onAgentRunTerminalOutcome?.("failed");
        await fixture.store.wait(fixture.task, 0);
      }
      expect(fixture.task.status).toMatchObject({
        state: "TASK_STATE_FAILED",
        message: { parts: [{ text: "Agent run failed" }] },
      });
      expect(fixture.task.artifacts).toEqual([]);
    },
  );

  it("lets only the retained batch write the task after a direct dispatch failure", async () => {
    const fail = vi.spyOn(fixture.store, "fail");
    const complete = vi.spyOn(fixture.store, "complete");
    const error = new Error("Direct finalization failed");
    fixture.dispatch.mockImplementation(async (turn) => {
      turn.replyOptions?.onQueuedFollowupReplyBatch?.onYielded?.("original");
      turn.replyOptions?.onAgentRunTerminalOutcome?.("failed");
      turn.delivery.onError?.(error, { kind: "final" });
      await turn.delivery.deliver({ text: "Predecessor status" }, { kind: "final" });
      throw error;
    });
    await fixture.run();
    expect(fail).not.toHaveBeenCalled();
    expect(complete).not.toHaveBeenCalled();
    expect(fixture.task.status.state).toBe("TASK_STATE_WORKING");
    const [turn] = fixture.dispatch.mock.calls[0]!;
    await turn.replyOptions?.onQueuedFollowupReplyBatch?.({
      kind: "queued-followup",
      runId: "successor",
      originatingChannel: "a2a",
      payloads: [{ text: "Resumed answer" }],
      completion: { kind: "completed" },
    });
    expect(complete).toHaveBeenCalledExactlyOnceWith(fixture.task.id, "Resumed answer", []);
    expect(fixture.task.status.state).toBe("TASK_STATE_COMPLETED");
  });

  it.each(["hermes", "crew"])(
    "correlates interleaved same-context replies from %s",
    async (peerName) => {
      fixture.params.account.config.peers!.crew = { token: "second-token" };
      const second = await fixture.store.create(fixture.task.contextId, peerName, "second");
      fixture.store.start(second.id);
      fixture.dispatch.mockImplementation(async (turn) => dispatched(turn, "followup"));
      const config = { session: { dmScope: "per-channel-peer" as const } };
      await Promise.all([
        fixture.run({ config }),
        fixture.run({ config, taskId: second.id, messageId: "second", peerName }),
      ]);
      const turnFor = (messageId: string) =>
        fixture.dispatch.mock.calls.find(([turn]) => turn.ctxPayload.MessageSid === messageId)?.[0];
      const firstTurn = turnFor(fixture.params.messageId);
      const secondTurn = turnFor("second");
      expect(fixture.dispatch).toHaveBeenCalledTimes(2);
      expect(firstTurn!.route.sessionKey === secondTurn!.route.sessionKey).toBe(
        peerName === "hermes",
      );
      expect([firstTurn!.ctxPayload.From, secondTurn!.ctxPayload.From]).toEqual([
        "a2a:hermes",
        `a2a:${peerName}`,
      ]);
      await secondTurn!.replyOptions?.onQueuedFollowupReplyBatch?.({
        kind: "queued-followup",
        runId: "second",
        originatingChannel: "a2a",
        payloads: [{ text: "second reply" }],
        completion: { kind: "completed" },
      });
      await firstTurn!.replyOptions?.onQueuedFollowupReplyBatch?.({
        kind: "queued-followup",
        runId: "first",
        originatingChannel: "a2a",
        payloads: [{ text: "first reply" }],
        completion: { kind: "completed" },
      });
      expect(fixture.task.artifacts[0]?.parts).toEqual([{ text: "first reply" }]);
      expect(fixture.store.get(second.id, peerName)?.artifacts[0]?.parts).toEqual([
        { text: "second reply" },
      ]);
    },
  );

  it.each([
    [
      "answer",
      { kind: "completed" as const },
      [
        { text: "queued answer" },
        { text: "host notice", isStatusNotice: true },
        setReplyPayloadMetadata({ text: "metadata-only notice" }, { hostNotice: true }),
        { text: "reasoning", isReasoning: true },
        { text: "private provider error", isError: true },
        { text: "second paragraph" },
      ],
      "TASK_STATE_COMPLETED",
      "queued answer\n\nsecond paragraph",
    ],
    ["silence", { kind: "completed" as const }, [], "TASK_STATE_COMPLETED", undefined],
    [
      "failure",
      { kind: "failed" as const, error: "private provider details" },
      [],
      "TASK_STATE_FAILED",
      undefined,
    ],
    ["abort", { kind: "aborted" as const }, [], "TASK_STATE_FAILED", undefined],
  ])(
    "settles a queued %s only on its task and never reopens it",
    async (_label, completion, payloads, state, text) => {
      fixture.dispatch.mockImplementation(async (turn) => dispatched(turn, "followup"));
      await fixture.run();
      const other = await fixture.store.create(fixture.task.contextId, "hermes", "next-task");
      fixture.store.start(other.id);
      const turn = fixture.dispatch.mock.calls[0]![0];
      const deliver = turn.replyOptions?.onQueuedFollowupReplyBatch;
      expect(deliver).toBeDefined();
      const batch = {
        kind: "queued-followup" as const,
        runId: "queued-run",
        originatingChannel: "a2a",
        payloads,
      };
      await deliver?.({ ...batch, completion: { kind: "progress" } });
      expect(fixture.task.status.state).toBe("TASK_STATE_WORKING");
      await deliver?.({ ...batch, completion });
      expect(fixture.task.status.state).toBe(state);
      expect(fixture.task.artifacts).toEqual(
        text ? [{ artifactId: expect.any(String), parts: [{ text }] }] : [],
      );
      await deliver?.({
        ...batch,
        payloads: [{ text: "late answer" }],
        completion: { kind: "completed" },
      });
      expect(fixture.task.status.state).toBe(state);
      expect(fixture.task.artifacts).toEqual(
        text ? [{ artifactId: expect.any(String), parts: [{ text }] }] : [],
      );
      expect(other.status.state).toBe("TASK_STATE_WORKING");
    },
  );

  it.each([
    ["completes", "completed", "TASK_STATE_COMPLETED", undefined],
    ["fails", "failed", "TASK_STATE_FAILED", "Agent run failed"],
    ["is cancelled", undefined, "TASK_STATE_FAILED", "Agent run aborted"],
  ] as const)(
    "settles a message steered into the active run when that run %s",
    async (_l, outcome, state, status) => {
      const run = Promise.withResolvers<void>();
      const steered = await fixture.store.create(fixture.task.contextId, "hermes", "steered");
      fixture.store.start(steered.id);
      fixture.dispatch
        .mockImplementationOnce(async (turn) => {
          await run.promise;
          if (outcome) {
            turn.replyOptions?.onAgentRunTerminalOutcome?.(outcome);
          }
          return dispatched(turn);
        })
        .mockImplementationOnce(async (turn) => dispatched(turn, "steer"));
      const host = fixture.run();
      await vi.waitFor(() => expect(fixture.dispatch).toHaveBeenCalledTimes(1));
      const hostTurn = fixture.dispatch.mock.calls[0]![0];
      await hostTurn.delivery.deliver({ text: "ONE" }, { kind: "final" });
      await fixture.run({ taskId: steered.id, messageId: "steered" });
      expect(steered.status.state).toBe("TASK_STATE_WORKING");
      await hostTurn.delivery.deliver({ text: "TWO" }, { kind: "final" });
      run.resolve();
      await host;
      expect(steered.status.state).toBe(state);
      if (outcome === "completed") {
        expect(steered.artifacts).toEqual([
          { artifactId: expect.any(String), parts: [{ text: "TWO" }] },
        ]);
      } else {
        expect(steered.artifacts).toEqual([]);
        expect(steered.status).toMatchObject({ message: { parts: [{ text: status }] } });
      }
    },
  );

  it("settles a message steered into a queued followup's run with that run's batch", async () => {
    const steered = await fixture.store.create(fixture.task.contextId, "hermes", "steered");
    fixture.store.start(steered.id);
    fixture.dispatch
      .mockImplementationOnce(async (turn) => dispatched(turn, "followup"))
      .mockImplementationOnce(async (turn) => dispatched(turn, "steer"));
    await fixture.run();
    const queuedTurn = fixture.dispatch.mock.calls[0]![0];
    queuedTurn.replyOptions?.onPreparedAgentRunStart?.({
      runId: "queued-run",
      transcriptStart: null,
    });
    await fixture.run({ taskId: steered.id, messageId: "steered" });
    expect(steered.status.state).toBe("TASK_STATE_WORKING");
    await queuedTurn.replyOptions?.onQueuedFollowupReplyBatch?.({
      kind: "queued-followup",
      runId: "queued-run",
      originatingChannel: "a2a",
      payloads: [{ text: "ONE" }, { text: "TWO" }],
      completion: { kind: "completed" },
    });
    expect(fixture.task.status.state).toBe("TASK_STATE_COMPLETED");
    expect(steered.status.state).toBe("TASK_STATE_COMPLETED");
    expect(steered.artifacts).toEqual([
      { artifactId: expect.any(String), parts: [{ text: "ONE\n\nTWO" }] },
    ]);
  });

  it("propagates dispatch failure to the HTTP owner", async () => {
    const failure = new Error("provider unavailable");
    fixture.dispatch.mockRejectedValue(failure);
    await expect(fixture.run()).rejects.toBe(failure);
  });

  it("routes a stable peer binding before account fallback while preserving exact context overrides", async () => {
    const exactTask = await fixture.store.create("ctx-exact", "hermes", "exact-message");
    fixture.store.start(exactTask.id);
    fixture.dispatch.mockImplementation(async (turn) => dispatched(turn));
    const bindings = [
      ["a2a_context", "hermes:ctx-exact"],
      ["a2a_restricted", "hermes"],
      ["main", undefined],
    ] as const;
    const config = {
      agents: { entries: { main: {}, a2a_restricted: {}, a2a_context: {} } },
      bindings: bindings.map(([agentId, peerId]) => ({
        type: "route" as const,
        agentId,
        match: {
          channel: "a2a",
          accountId: "default",
          ...(peerId ? { peer: { kind: "direct" as const, id: peerId } } : {}),
        },
      })),
    };

    await fixture.run({ config });
    await fixture.run({
      config,
      taskId: exactTask.id,
      contextId: exactTask.contextId,
      messageId: "exact-message",
    });

    const dispatches = fixture.dispatch.mock.calls;
    expect(dispatches.map(([{ route }]) => [route.agentId, route.sessionKey])).toEqual([
      ["a2a_restricted", "agent:a2a_restricted:a2a:default:direct:hermes:ctx-inbound"],
      ["a2a_context", "agent:a2a_context:a2a:default:direct:hermes:ctx-exact"],
    ]);
    expect(fixture.task.status.state).toBe("TASK_STATE_COMPLETED");
    expect(fixture.task.artifacts).toEqual([]);
  });

  it("rejects a sender missing from the configured peer allowlist before dispatch", async () => {
    fixture = await createA2aInboundFixture("unknown-peer");

    await fixture.run();

    expect(fixture.task.status.state).toBe("TASK_STATE_REJECTED");
    expect(fixture.dispatch).not.toHaveBeenCalled();
  });

  it.each([
    ["declines", { kind: "drop" as const, reason: "policy-blocked" }, "TASK_STATE_REJECTED"],
    ["accepts without running", { kind: "dispatch" as const }, "TASK_STATE_FAILED"],
  ])("settles tasks the runtime %s", async (_label, admission, state) => {
    fixture.dispatch.mockResolvedValue({ admission, dispatched: false });
    await fixture.run();
    expect(fixture.task.status.state).toBe(state);
  });
});
