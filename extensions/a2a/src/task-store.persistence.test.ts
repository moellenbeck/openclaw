import { createPluginStateKeyedStoreV2ForTests } from "openclaw/plugin-sdk/plugin-state-test-runtime";
import { createOpenClawTestState } from "openclaw/plugin-sdk/test-state";
import { expect, it, vi } from "vitest";
import { A2aTaskStore } from "./task-store.js";
import { createTerminalStoreFixture } from "./task-store.test-support.js";

it("rejects new admissions at capacity without evicting an unfinished task", async () => {
  const state = await createOpenClawTestState({ label: "a2a-active-capacity" });
  try {
    type Active = Parameters<ConstructorParameters<typeof A2aTaskStore>[1]["register"]>[1];
    const active = createPluginStateKeyedStoreV2ForTests<Active>(
      "a2a",
      {
        namespace: "a2a-active-capacity",
        maxEntries: 2,
        overflowPolicy: "reject-new",
        env: state.env,
      },
      { assertCurrent() {} },
    );
    const durable = createTerminalStoreFixture();
    const store = new A2aTaskStore(durable, active);
    const first = await store.create("ctx", "alice", "first");
    const second = await store.create("ctx", "alice", "second");
    await expect(store.create("ctx", "alice", "third")).rejects.toMatchObject({
      code: "PLUGIN_STATE_LIMIT_EXCEEDED",
    });
    expect((await active.entries()).map((entry) => entry.key).toSorted()).toEqual(
      [first.id, second.id].toSorted(),
    );
    await store.complete(first.id, "done");
    const third = await store.create("ctx", "alice", "third");
    const reopened = new A2aTaskStore(durable, active);
    await reopened.restore();
    expect((await reopened.create("ctx", "alice", "second")).id).toBe(second.id);
    expect((await reopened.create("ctx", "alice", "third")).id).toBe(third.id);
    expect(reopened.get(second.id, "alice")?.status.state).toBe("TASK_STATE_FAILED");
  } finally {
    await state.cleanup();
  }
});

it("settles a definite production storage-limit rejection without retaining a false success", async () => {
  const state = await createOpenClawTestState({ label: "a2a-terminal-storage-limit" });
  try {
    type Terminal = Parameters<ConstructorParameters<typeof A2aTaskStore>[0]["register"]>[1];
    const durable = createPluginStateKeyedStoreV2ForTests<Terminal>(
      "a2a",
      {
        namespace: "a2a-terminal-default",
        maxEntries: 500,
        env: state.env,
      },
      { assertCurrent() {} },
    );
    type Active = Parameters<ConstructorParameters<typeof A2aTaskStore>[1]["register"]>[1];
    const active = createPluginStateKeyedStoreV2ForTests<Active>(
      "a2a",
      {
        namespace: "a2a-active-default",
        maxEntries: 500,
        overflowPolicy: "reject-new",
        env: state.env,
      },
      { assertCurrent() {} },
    );
    const register = vi.spyOn(durable, "register");
    const store = new A2aTaskStore(durable, active);
    const task = await store.create("ctx", "alice", "m".repeat(800_000));
    store.start(task.id);
    const waiting = store.wait(task, 0);
    const settled = vi.fn();
    void waiting.then(settled);
    await expect(store.complete(task.id, "r".repeat(300_000))).resolves.toMatchObject({
      status: { state: "TASK_STATE_FAILED" },
      artifacts: [{ parts: [{ text: "r".repeat(300_000) }] }],
    });
    await expect(waiting).resolves.toMatchObject({
      status: {
        state: "TASK_STATE_FAILED",
        message: {
          parts: [
            {
              text: "A2A terminal result could not be stored; task identity is retained for recovery (PLUGIN_STATE_LIMIT_EXCEEDED)",
            },
          ],
        },
      },
    });
    expect(settled).toHaveBeenCalledOnce();
    expect(store.get(task.id, "alice")?.status.state).toBe("TASK_STATE_FAILED");
    expect(store.get(task.id, "bob")).toBeUndefined();
    await expect(store.fail(task.id, "dispatch fallback")).resolves.toBe(task);
    await expect(store.stop()).resolves.toBeUndefined();
    expect(register).toHaveBeenCalledOnce();
    expect(await durable.entries()).toEqual([]);
    expect(await active.entries()).toHaveLength(1);
    const reopened = new A2aTaskStore(durable, active);
    await reopened.restore();
    expect(reopened.get(task.id, "alice")?.status.state).toBe("TASK_STATE_FAILED");
    expect((await reopened.create("ctx", "alice", "m".repeat(800_000))).id).toBe(task.id);
    expect(await active.entries()).toEqual([]);
  } finally {
    await state.cleanup();
  }
});

it("retains bounded raw results in native storage across reopen and omits attachments over the JSON budget", async () => {
  const state = await createOpenClawTestState({ label: "a2a-raw-retention" });
  try {
    type Terminal = Parameters<ConstructorParameters<typeof A2aTaskStore>[0]["register"]>[1];
    const durable = createPluginStateKeyedStoreV2ForTests<Terminal>(
      "a2a",
      { namespace: "a2a-raw-retention", maxEntries: 500, defaultTtlMs: 86400000, env: state.env },
      { assertCurrent() {} },
    );
    const active = createTerminalStoreFixture().active;
    const store = new A2aTaskStore(durable, active);
    const files = Array.from({ length: 2 }, () => ({
      raw: Buffer.alloc(128 * 1024, 17).toString("base64"),
      filename: "bounded.bin",
    }));
    const task = await store.create("ctx", "alice", "raw");
    await store.complete(task.id, "kept text", files);
    const reopened = new A2aTaskStore(durable, active);
    await reopened.restore();
    expect(reopened.get(task.id, "alice")?.artifacts[0]?.parts).toEqual([
      { text: "kept text" },
      ...files,
    ]);
    expect(reopened.get(task.id, "bob")).toBeUndefined();
    const large = await store.create("ctx", "alice", "large");
    await store.complete(large.id, "x".repeat(500 * 1024), files);
    expect(large.status.state).toBe("TASK_STATE_COMPLETED");
    expect(large.artifacts[0]?.parts).toEqual([
      { text: "x".repeat(500 * 1024) },
      { text: expect.stringContaining("attachments omitted") },
    ]);
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 86400001);
    expect(await durable.entries()).toEqual([]);
    const expired = new A2aTaskStore(durable, active);
    await expired.restore();
    expect(expired.get(task.id, "alice")).toBeUndefined();
  } finally {
    vi.restoreAllMocks();
    await state.cleanup();
  }
});
