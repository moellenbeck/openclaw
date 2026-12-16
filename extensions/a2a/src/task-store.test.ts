import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { A2aTaskStore } from "./task-store.js";
import { createTerminalStoreFixture } from "./task-store.test-support.js";

describe("A2A task store", () => {
  let store: A2aTaskStore;
  const create = (message: string, owner = "alice") => store.create(`ctx-${owner}`, owner, message);
  beforeEach(() => {
    const durable = createTerminalStoreFixture();
    store = new A2aTaskStore(durable, durable.active);
  });
  afterEach(async () => {
    await store.stop();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("paginates large artifact responses within the HTTP budget without dropping retained tasks", async () => {
    const durable = createTerminalStoreFixture();
    const writer = new A2aTaskStore(durable, durable.active);
    for (let index = 0; index < 3; index++) {
      const task = await writer.create("large-list", "alice", `large-${index}`);
      await writer.complete(task.id, "x".repeat(400_000));
    }
    const reader = new A2aTaskStore(durable, durable.active);
    await reader.restore();
    const params = { pageSize: 50, includeArtifacts: true };
    const first = reader.list("alice", params, 1024 * 1024);
    expect(first.tasks).toHaveLength(2);
    expect(first.totalSize).toBe(3);
    expect(Buffer.byteLength(JSON.stringify(first))).toBeLessThan(1024 * 1024);
    const second = reader.list("alice", { ...params, pageToken: first.nextPageToken }, 1024 * 1024);
    expect(second.tasks).toHaveLength(1);
    expect(second.nextPageToken).toBe("");
    expect(new Set([...first.tasks, ...second.tasks].map((task) => task.id)).size).toBe(3);
    expect(reader.list("bob", params, 1024 * 1024).tasks).toEqual([]);
    expect(
      reader.list("alice", { ...params, includeArtifacts: false }, 1024 * 1024).tasks,
    ).toHaveLength(3);
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 25 * 60 * 60 * 1000);
    expect(reader.list("alice", params, 1024 * 1024).totalSize).toBe(0);
    await writer.stop();
    await reader.stop();
  });

  it("persists file-only artifacts and restores their metadata without inline binary bytes", async () => {
    const durable = createTerminalStoreFixture();
    const writer = new A2aTaskStore(durable, durable.active);
    const task = await writer.create("files", "alice", "file-message");
    const part = {
      url: "https://gateway.example/a2a/v1?file=file-id",
      filename: "report.pdf",
      mediaType: "application/pdf",
    };
    await writer.complete(task.id, undefined, [part]);
    const reader = new A2aTaskStore(durable, durable.active);
    try {
      await reader.restore();
      expect(reader.get(task.id, "alice")).toMatchObject({
        status: { state: "TASK_STATE_COMPLETED" },
        artifacts: [{ parts: [part] }],
      });
      expect(reader.get(task.id, "bob")).toBeUndefined();
    } finally {
      await writer.stop();
      await reader.stop();
    }
  });

  it("completes empty replies without inventing an artifact", async () => {
    expect(await store.complete((await create("empty")).id, undefined)).toMatchObject({
      status: {
        state: "TASK_STATE_COMPLETED",
        message: { role: "ROLE_AGENT", parts: [{ text: "Agent completed without reply text" }] },
      },
      artifacts: [],
    });
  });

  it("keeps an unconfirmed stop nonterminal after timeout and persists its eventual confirmation", async () => {
    vi.useFakeTimers();
    const durable = createTerminalStoreFixture();
    const tasks = new A2aTaskStore(durable, durable.active);
    const task = await tasks.create("cancel-context", "alice", "cancel-message");
    tasks.start(task.id);
    const stopped = Promise.withResolvers<void>();
    const cancel = vi.fn(() => stopped.promise);
    tasks.bindCancellation(task.id, cancel);
    const pending = tasks.cancel(task.id, "alice");
    const timeout = expect(pending).rejects.toMatchObject({ code: -32002 });
    await vi.advanceTimersByTimeAsync(10_000);
    await timeout;
    expect(task.status.state).toBe("TASK_STATE_WORKING");
    const again = tasks.cancel(task.id, "alice");
    stopped.resolve();
    await expect(again).resolves.toMatchObject({ status: { state: "TASK_STATE_CANCELED" } });
    expect(cancel).toHaveBeenCalledOnce();
    const restored = new A2aTaskStore(durable, durable.active);
    await restored.restore();
    expect(restored.get(task.id, "alice")?.status.state).toBe("TASK_STATE_CANCELED");
    expect((await restored.create("cancel-context", "alice", "cancel-message")).id).toBe(task.id);
    await tasks.stop();
    await restored.stop();
  });

  it.each(["TASK_STATE_INPUT_REQUIRED", "TASK_STATE_AUTH_REQUIRED"] as const)(
    "releases waits on %s and keeps the original task available for continuation",
    async (state) => {
      vi.useFakeTimers();
      const task = await create("interrupted");
      store.start(task.id);
      const waiting = store.wait(task, 120_000);
      const resolved = vi.fn();
      void waiting.then(resolved);
      store.interrupt(task.id, state, "Choose the target region");
      await vi.advanceTimersByTimeAsync(0);
      expect(resolved).toHaveBeenCalledOnce();
      expect(task.status).toMatchObject({
        state,
        message: { parts: [{ text: "Choose the target region" }] },
      });
      await expect(store.wait(task, 120_000)).resolves.toBe(task);
      expect((await create("interrupted")).id).toBe(task.id);
      expect(store.start(task.id)).toBeUndefined();
      expect(store.resume(task.id)).toBe(task);
      expect(task.status).toMatchObject({ state: "TASK_STATE_WORKING" });
      await store.complete(task.id, "Chosen region accepted");
      expect(store.resume(task.id)).toBeUndefined();
      expect(store.interrupt(task.id, state, "Stale question")).toBeUndefined();
      expect(task.status.state).toBe("TASK_STATE_COMPLETED");
    },
  );

  it("records bounded failures and policy rejections without consuming sibling replies", async () => {
    const failed = await create("failed");
    const rejected = await create("rejected");
    const active = await create("active");

    expect(await store.fail(failed.id, new Error(`${"x".repeat(511)}😀tail`))).toMatchObject({
      status: { state: "TASK_STATE_FAILED", message: { parts: [{ text: "x".repeat(511) }] } },
    });
    expect(await store.reject(rejected.id, "peer blocked")).toMatchObject({
      status: { state: "TASK_STATE_REJECTED", message: { parts: [{ text: "peer blocked" }] } },
    });
    expect((await store.complete(active.id, "active reply"))?.id).toBe(active.id);
  });

  it("fails outstanding HTTP waits on shutdown", async () => {
    const task = await create("shutdown");
    store.start(task.id);
    const waiting = store.wait(task, 120_000);

    await store.stop();

    await expect(waiting).resolves.toMatchObject({ status: { state: "TASK_STATE_FAILED" } });
    expect(store.get(task.id, "alice")).toBeUndefined();
  });

  it("does not report successful cancellation when shutdown settled an unknown outcome first", async () => {
    const task = await create("shutdown-during-cancel");
    store.start(task.id);
    const stopped = Promise.withResolvers<void>();
    store.bindCancellation(task.id, () => stopped.promise);
    const pending = store.cancel(task.id, "alice");
    const rejected = expect(pending).rejects.toMatchObject({ code: -32002 });
    await store.stop();
    stopped.resolve();
    await rejected;
    expect(task.status.state).toBe("TASK_STATE_FAILED");
  });

  it("keeps a resumed wait registered while the interrupted wait cleans up", async () => {
    vi.useFakeTimers();
    const task = await create("resume-during-cleanup");
    store.start(task.id);
    const interrupted = store.wait(task, 120_000);
    store.interrupt(task.id, "TASK_STATE_INPUT_REQUIRED", "Choose a region");
    store.resume(task.id);
    const resumed = vi.fn();
    void store.wait(task, 120_000).then(resumed);
    await interrupted;
    await store.complete(task.id, "Region chosen");
    await vi.advanceTimersByTimeAsync(0);
    expect(resumed).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps a later observer waiting after a sibling times out", async () => {
    vi.useFakeTimers();
    const task = await create("observers");
    store.start(task.id);
    const first = store.wait(task, 10);
    await vi.advanceTimersByTimeAsync(5);
    const second = store.wait(task, 20);
    const secondSettled = vi.fn();
    void second.then(secondSettled);

    await vi.advanceTimersByTimeAsync(5);
    const timedOut = await first;
    expect(timedOut).toBe(task);
    expect(timedOut?.status.state).toBe("TASK_STATE_WORKING");
    expect(secondSettled).not.toHaveBeenCalled();

    await store.complete(task.id, "final reply");
    await expect(second).resolves.toBe(task);
    expect(timedOut?.status.state).toBe("TASK_STATE_COMPLETED");
    expect(task.artifacts[0]?.parts).toEqual([{ text: "final reply" }]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("evicts the oldest completed tasks after the 500-entry retention cap", async () => {
    const completedIds: string[] = [];
    for (let index = 0; index <= 500; index += 1) {
      const task = await create(`message-${index}`);
      completedIds.push(task.id);
      await store.complete(task.id, "done");
    }

    expect(store.get(completedIds[0]!, "alice")).toBeUndefined();
    expect(store.get(completedIds[1]!, "alice")).toBeDefined();
    expect(store.get(completedIds[500]!, "alice")).toBeDefined();
    expect((await create("message-0")).id).not.toBe(completedIds[0]);
  });

  it("expires completed tasks after 24 hours without evicting active tasks", async () => {
    const currentTime = 1_800_000_000_000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(currentTime);
    const completed = await create("expired-message");
    await store.complete(completed.id, "done");
    const active = await create("active");

    clock.mockReturnValue(currentTime + 24 * 60 * 60 * 1000);

    expect(store.get(completed.id, "alice")).toBeUndefined();
    expect(store.get(active.id, "alice")).toBe(active);
    expect((await create("expired-message")).id).not.toBe(completed.id);
  });
});

describe("A2A terminal recovery", () => {
  it("does not expire an identity whose terminal result could not be stored", async () => {
    const durable = createTerminalStoreFixture();
    const store = new A2aTaskStore(durable, durable.active);
    const task = await store.create("ctx", "alice", "oversized-result");
    vi.spyOn(durable, "register").mockRejectedValueOnce(
      Object.assign(new Error("too large"), {
        code: "PLUGIN_STATE_LIMIT_EXCEEDED",
      }),
    );
    await store.complete(task.id, "result");
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 25 * 60 * 60 * 1000);
    try {
      expect((await store.create("ctx", "alice", "oversized-result")).id).toBe(task.id);
      expect(durable.active.rows.size).toBe(1);
    } finally {
      clock.mockRestore();
    }
  });

  it("keeps ambiguous admission failures reserved until recovery", async () => {
    const durable = createTerminalStoreFixture();
    const write = durable.active.register;
    const register = vi.spyOn(durable.active, "register").mockImplementation(async (...args) => {
      await write(...args);
      throw new Error("admission acknowledgement lost");
    });
    const first = new A2aTaskStore(durable, durable.active);
    await expect(first.create("ctx", "alice", "ambiguous-admission")).rejects.toThrow(
      "acknowledgement lost",
    );
    await expect(first.create("ctx", "alice", "ambiguous-admission")).rejects.toThrow(
      "acknowledgement lost",
    );
    expect(register).toHaveBeenCalledOnce();
    const taskId = [...durable.active.rows.keys()][0];
    const reopened = new A2aTaskStore(durable, durable.active);
    await reopened.restore();
    const replay = await reopened.create("ctx", "alice", "ambiguous-admission");
    expect(replay.id).toBe(taskId);
    expect(replay.status.state).toBe("TASK_STATE_FAILED");
    expect(reopened.start(replay.id)).toBeUndefined();
  });

  it("prefers committed completion over a leftover active record", async () => {
    const durable = createTerminalStoreFixture();
    const first = new A2aTaskStore(durable, durable.active);
    const task = await first.create("ctx", "alice", "cleanup-interrupted");
    vi.spyOn(durable.active, "delete").mockRejectedValueOnce(new Error("cleanup interrupted"));
    await expect(first.complete(task.id, "committed answer")).rejects.toThrow(
      "cleanup interrupted",
    );
    const reopened = new A2aTaskStore(durable, durable.active);
    await reopened.restore();
    expect(reopened.get(task.id, "alice")).toMatchObject({
      status: { state: "TASK_STATE_COMPLETED" },
      artifacts: [{ parts: [{ text: "committed answer" }] }],
    });
    expect(durable.active.rows.size).toBe(0);
  });

  it("retains an interrupted task and its message identity without restarting execution", async () => {
    const durable = createTerminalStoreFixture();
    const first = new A2aTaskStore(durable, durable.active);
    const task = await first.create("ctx", "alice", "interrupted");
    first.start(task.id);
    const reopened = new A2aTaskStore(durable, durable.active);
    await reopened.restore();
    expect(reopened.get(task.id, "alice")).toMatchObject({
      id: task.id,
      status: {
        state: "TASK_STATE_FAILED",
        message: {
          parts: [{ text: expect.stringContaining("outcome may be unknown") }],
        },
      },
    });
    const replay = await reopened.create("another-context", "alice", "interrupted");
    expect(replay.id).toBe(task.id);
    expect(reopened.start(replay.id)).toBeUndefined();
    expect(reopened.get(task.id, "bob")).toBeUndefined();
  });

  it("restores terminal results and peer-scoped deduplication without reviving active inference", async () => {
    const durable = createTerminalStoreFixture();
    const first = new A2aTaskStore(durable, durable.active);
    const completed = await first.create("ctx", "alice", "done");
    const failed = await first.create("ctx", "alice", "failed");
    const active = await first.create("ctx", "alice", "active");
    first.start(active.id);
    await first.complete(completed.id, "answer");
    await first.fail(failed.id, "provider failed");

    const reopened = new A2aTaskStore(durable, durable.active);
    await reopened.restore();
    expect(reopened.get(completed.id, "alice")).toEqual(completed);
    expect(reopened.get(failed.id, "alice")).toEqual(failed);
    expect(reopened.get(completed.id, "bob")).toBeUndefined();
    expect(reopened.get(active.id, "alice")?.status.state).toBe("TASK_STATE_FAILED");
    expect((await reopened.create("different-context", "alice", "done")).id).toBe(completed.id);
    expect((await reopened.create("ctx", "bob", "done")).id).not.toBe(completed.id);
  });

  it("keeps the original expiry and finish-order cap after reopening", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
    try {
      const durable = createTerminalStoreFixture();
      const first = new A2aTaskStore(durable, durable.active);
      const tasks = await Promise.all(
        Array.from({ length: 501 }, (_, index) => first.create("ctx", "alice", `${index}`)),
      );
      for (const task of tasks.toReversed()) {
        await first.complete(task.id, task.id);
      }
      const reopened = new A2aTaskStore(durable, durable.active);
      await reopened.restore();
      expect(reopened.get(tasks[500]!.id, "alice")).toBeUndefined();
      expect(reopened.get(tasks[499]!.id, "alice")).toBeDefined();
      expect(reopened.get(tasks[0]!.id, "alice")).toBeDefined();
      clock.mockReturnValue(1_800_000_000_000 + 24 * 60 * 60 * 1000);
      const expired = new A2aTaskStore(durable, durable.active);
      await expired.restore();
      expect(expired.get(tasks[0]!.id, "alice")).toBeUndefined();
    } finally {
      clock.mockRestore();
    }
  });

  it("does not publish or resolve waiters before persistence, and joins it on stop", async () => {
    const durable = createTerminalStoreFixture();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const register = durable.register;
    durable.register = async (...args) => {
      await gate;
      await register(...args);
    };
    const store = new A2aTaskStore(durable, durable.active);
    const task = await store.create("ctx", "alice", "stalled");
    store.start(task.id);
    const waiting = store.wait(task, 120_000);
    const completed = store.complete(task.id, "answer");
    const stopped = vi.fn();
    const stopping = store.stop().then(stopped);
    await Promise.resolve();
    expect(task.status.state).toBe("TASK_STATE_WORKING");
    expect(store.get(task.id, "alice")?.artifacts).toEqual([]);
    expect(stopped).not.toHaveBeenCalled();
    release();
    await expect(completed).resolves.toMatchObject({ status: { state: "TASK_STATE_COMPLETED" } });
    await expect(waiting).resolves.toMatchObject({ status: { state: "TASK_STATE_COMPLETED" } });
    await stopping;
    const reopened = new A2aTaskStore(durable, durable.active);
    await reopened.restore();
    expect(reopened.get(task.id, "alice")?.artifacts[0]?.parts).toEqual([{ text: "answer" }]);
  });

  it("never overwrites a possibly committed result after losing the write acknowledgement", async () => {
    const durable = createTerminalStoreFixture();
    const register = vi.spyOn(durable, "register").mockImplementation(async (...args) => {
      const [key, value] = args;
      durable.rows.set(key, { key, value: structuredClone(value), createdAt: Date.now() });
      throw new Error("acknowledgement lost");
    });
    const store = new A2aTaskStore(durable, durable.active);
    const task = await store.create("ctx", "alice", "ambiguous");
    await expect(store.complete(task.id, "real answer")).rejects.toThrow("acknowledgement lost");
    await expect(store.fail(task.id, "synthetic failure")).rejects.toThrow("acknowledgement lost");
    await expect(store.stop()).rejects.toThrow("acknowledgement lost");
    expect(register).toHaveBeenCalledTimes(1);
    const reopened = new A2aTaskStore(durable, durable.active);
    await reopened.restore();
    expect(reopened.get(task.id, "alice")?.status.state).toBe("TASK_STATE_COMPLETED");
  });

  it("refuses persisted nonterminal or unknown states before accepting reads", async () => {
    const durable = createTerminalStoreFixture();
    const first = new A2aTaskStore(durable, durable.active);
    const task = await first.create("ctx", "alice", "invalid");
    await first.complete(task.id, "answer");
    for (const state of ["TASK_STATE_WORKING", "unknown"]) {
      for (const row of durable.rows.values()) {
        Reflect.set(row.value.task.status, "state", state);
      }
      await expect(new A2aTaskStore(durable, durable.active).restore()).rejects.toThrow(
        "Invalid persisted",
      );
    }
  });
});

describe("A2A question continuation identity", () => {
  it("retains answer identities across questions and a crash without answering twice", async () => {
    const durable = createTerminalStoreFixture();
    const store = new A2aTaskStore(durable, durable.active);
    const task = await store.create("ctx", "alice", "initial");
    store.start(task.id);
    store.interrupt(task.id, "TASK_STATE_INPUT_REQUIRED", "Region?", "question-one");
    const answer = vi.fn(async (questionId: string) => {
      expect(questionId).toBe("question-one");
      expect(durable.active.rows.get(task.id)?.value.continuationMessageKeys).toEqual([
        JSON.stringify(["alice", "answer-one"]),
      ]);
      store.resume(task.id, questionId);
      store.interrupt(task.id, "TASK_STATE_INPUT_REQUIRED", "Name?", "question-two");
    });
    await store.continue(task.id, "alice", "answer-one", answer);
    await store.continue(task.id, "alice", "answer-one", answer);
    expect(answer).toHaveBeenCalledOnce();
    expect(task.status).toMatchObject({
      state: "TASK_STATE_INPUT_REQUIRED",
      message: { messageId: "question-two" },
    });
    const reopened = new A2aTaskStore(durable, durable.active);
    await reopened.restore();
    expect((await reopened.create("ctx", "alice", "initial")).id).toBe(task.id);
    expect((await reopened.create("ctx", "alice", "answer-one")).id).toBe(task.id);
    await reopened.continue(task.id, "alice", "answer-one", answer);
    expect(answer).toHaveBeenCalledOnce();
    expect(reopened.get(task.id, "alice")?.status.state).toBe("TASK_STATE_FAILED");
    await reopened.stop();
  });

  it("joins duplicate answers before the journal write settles", async () => {
    const durable = createTerminalStoreFixture();
    const store = new A2aTaskStore(durable, durable.active);
    const task = await store.create("ctx", "alice", "initial");
    store.start(task.id);
    store.interrupt(task.id, "TASK_STATE_INPUT_REQUIRED", "Region?", "question-one");
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const register = durable.active.register;
    vi.spyOn(durable.active, "register").mockImplementation(async (...args) => {
      await gate;
      return register(...args);
    });
    const answer = vi.fn(async () => {
      store.resume(task.id);
    });
    const first = store.continue(task.id, "alice", "answer-one", answer);
    const replay = store.continue(task.id, "alice", "answer-one", answer);
    expect(answer).not.toHaveBeenCalled();
    release();
    await Promise.all([first, replay]);
    expect(answer).toHaveBeenCalledOnce();
    await store.complete(task.id, "done");
    const reopened = new A2aTaskStore(durable, durable.active);
    await reopened.restore();
    expect((await reopened.create("ctx", "alice", "answer-one")).id).toBe(task.id);
    await reopened.stop();
  });

  it("does not turn a peer or credential response into a question answer", async () => {
    const durable = createTerminalStoreFixture();
    const store = new A2aTaskStore(durable, durable.active);
    const task = await store.create("ctx", "alice", "initial");
    store.start(task.id);
    store.interrupt(
      task.id,
      "TASK_STATE_AUTH_REQUIRED",
      "Use the trusted dialog",
      "credential-one",
    );
    const answer = vi.fn(async () => {});
    await expect(store.continue(task.id, "bob", "answer", answer)).rejects.toThrow(
      "Task not found",
    );
    await expect(store.continue(task.id, "alice", "answer", answer)).rejects.toThrow(
      "not accepting",
    );
    expect(answer).not.toHaveBeenCalled();
    await store.stop();
  });
});
