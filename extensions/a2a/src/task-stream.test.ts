import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { afterEach, expect, it, vi } from "vitest";
import { A2aTaskStore } from "./task-store.js";
import { createTerminalStoreFixture } from "./task-store.test-support.js";
import { streamA2aTask } from "./task-stream.js";

afterEach(() => vi.useRealTimers());

it.each(["TASK_STATE_INPUT_REQUIRED", "TASK_STATE_AUTH_REQUIRED"] as const)(
  "publishes %s and ends the stream without completing the task",
  async (state) => {
    const { store, task, response, write, release } = await fixture();
    store.interrupt(task.id, state, "Input needed");
    expect(write).toHaveBeenCalledOnce();
    write.mockReturnValue(true);
    response.emit("drain");
    const events = String(write.mock.calls.at(-1)![0])
      .trim()
      .split("\n\n")
      .map((frame) => JSON.parse(frame.slice("data: ".length)).result);
    expect(events).toEqual([
      {
        statusUpdate: {
          taskId: task.id,
          contextId: task.contextId,
          status: task.status,
        },
      },
    ]);
    expect(release).toHaveBeenCalledOnce();
    expect(store.resume(task.id)).toBe(task);
    await store.complete(task.id, "Resumed answer");
    expect(write).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
    await store.stop();
  },
);

async function fixture() {
  vi.useFakeTimers();
  const durable = createTerminalStoreFixture();
  const store = new A2aTaskStore(durable, durable.active);
  const task = await store.create("slow-context", "peer", "original-message");
  await store.start(task.id);
  const response = new ServerResponse(new IncomingMessage(new Socket()));
  vi.spyOn(response, "flushHeaders").mockImplementation(() => {});
  const write = vi.spyOn(response, "write").mockReturnValue(false);
  vi.spyOn(response, "end").mockImplementation(() => {
    response.emit("finish");
    return response;
  });
  const destroy = vi.spyOn(response, "destroy").mockImplementation(() => {
    response.emit("close");
    return response;
  });
  const controller = new AbortController();
  const release = vi.fn();
  streamA2aTask({
    response,
    id: "subscribe",
    task,
    store,
    signal: controller.signal,
    release,
  });
  return { store, task, response, write, destroy, controller, release };
}

it("coalesces blocked writes into artifact and status events after the initial Task", async () => {
  const { store, task, response, write, release } = await fixture();
  for (let index = 0; index < 1000; index++) {
    store.preview(task.id, `native snapshot ${index}`);
  }
  await store.complete(task.id, "recorded final");
  expect(write).toHaveBeenCalledOnce();
  write.mockReturnValue(true);
  response.emit("drain");
  expect(write).toHaveBeenCalledTimes(2);
  const events = String(write.mock.calls[1]![0])
    .trim()
    .split("\n\n")
    .map((frame) => JSON.parse(frame.slice("data: ".length)).result);
  expect(events).toHaveLength(2);
  expect(events[0]).toMatchObject({
    artifactUpdate: {
      taskId: task.id,
      artifact: { parts: [{ text: "recorded final" }] },
      append: false,
      lastChunk: true,
    },
  });
  expect(events[1]).toMatchObject({
    statusUpdate: { taskId: task.id, status: { state: "TASK_STATE_COMPLETED" } },
  });
  expect(release).toHaveBeenCalledOnce();
  response.emit("close");
  expect(release).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
  await store.stop();
});

it.each(["disconnect", "deadline"])(
  "releases a %s subscription without cancelling execution",
  async (kind) => {
    const { store, task, response, write, release } = await fixture();
    if (kind === "disconnect") {
      response.emit("close");
    } else if (kind === "deadline") {
      await vi.advanceTimersByTimeAsync(120_000);
    }
    expect(release).toHaveBeenCalledOnce();
    store.preview(task.id, "native output after subscription ended");
    await store.complete(task.id, "final after disconnect");
    expect(write).toHaveBeenCalledOnce();
    expect(store.get(task.id, "peer")).toMatchObject({
      status: { state: "TASK_STATE_COMPLETED" },
      artifacts: [{ parts: [{ text: "final after disconnect" }] }],
    });
    expect(vi.getTimerCount()).toBe(0);
    await store.stop();
  },
);

it.each(["completed", "failed"])(
  "clears a provisional artifact with events when the final is %s without text",
  async (outcome) => {
    const { store, task, response, write, release } = await fixture();
    write.mockReturnValue(true);
    response.emit("drain");
    store.preview(task.id, "provisional text");
    if (outcome === "completed") {
      await store.complete(task.id, undefined);
    } else {
      await store.fail(task.id, "run failed");
    }
    const finalFrame = String(write.mock.calls.at(-1)![0]);
    const events = finalFrame
      .trim()
      .split("\n\n")
      .map((frame) => JSON.parse(frame.slice("data: ".length)).result);
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({
      artifactUpdate: { artifact: { parts: [{ text: "" }] }, append: false, lastChunk: true },
    });
    expect(events[1]).toMatchObject({
      statusUpdate: {
        taskId: task.id,
        status: { state: outcome === "completed" ? "TASK_STATE_COMPLETED" : "TASK_STATE_FAILED" },
      },
    });
    expect(store.get(task.id, "peer")?.artifacts).toEqual([]);
    expect(release).toHaveBeenCalledOnce();
    await store.stop();
  },
);
