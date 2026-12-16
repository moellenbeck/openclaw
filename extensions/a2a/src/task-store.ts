import { randomUUID } from "node:crypto";
import { createDeferred } from "openclaw/plugin-sdk/concurrency-runtime";
import type { PluginStateKeyedStore } from "openclaw/plugin-sdk/plugin-state-runtime";
import type { PluginRuntime } from "openclaw/plugin-sdk/runtime-store";
import { truncateUtf16Safe } from "openclaw/plugin-sdk/text-utility-runtime";
import { raceWithTimeout } from "openclaw/plugin-sdk/time-runtime";
import { createA2aPageToken, readA2aPageToken } from "./pagination.js";
import {
  A2aProtocolError,
  type A2aListTasksParams,
  type A2aMessageRecord,
  type A2aTaskRecord,
  type A2aMessagePart,
} from "./protocol.js";

const A2A_TERMINAL_MAX_TASKS = 500;
const A2A_TERMINAL_RETENTION_MS = 24 * 60 * 60 * 1000;
const A2A_ERROR_MAX_LENGTH = 512;

type StoredTerminalTask = {
  task: A2aTaskRecord;
  ownerPeer: string;
  messageKey: string;
  continuationMessageKeys?: string[];
  finishedAt: number;
};

type TerminalStore = Pick<PluginStateKeyedStore<StoredTerminalTask, 2>, "entries" | "register">;
type StoredActiveTask = Omit<StoredTerminalTask, "finishedAt">;
type ActiveStore = Pick<
  PluginStateKeyedStore<StoredActiveTask, 2>,
  "entries" | "register" | "delete"
>;

export function openActiveStore(runtime: PluginRuntime, accountId: string): ActiveStore {
  return runtime.state.openKeyedStoreV2<StoredActiveTask>({
    namespace: `a2a-active-${accountId}`,
    maxEntries: 500,
    overflowPolicy: "reject-new",
  });
}

export function openTerminalStore(runtime: PluginRuntime, accountId: string): TerminalStore {
  return runtime.state.openKeyedStoreV2<StoredTerminalTask>({
    namespace: `a2a-terminal-${accountId}`,
    maxEntries: A2A_TERMINAL_MAX_TASKS,
    defaultTtlMs: A2A_TERMINAL_RETENTION_MS,
  });
}

type A2aTaskWaiter = (task: A2aTaskRecord) => void;
type A2aTaskCancellation = {
  settled: Promise<A2aTaskRecord>;
  outcome?: A2aTaskRecord;
};

export function isTerminalTask(task: A2aTaskRecord): boolean {
  return [
    "TASK_STATE_COMPLETED",
    "TASK_STATE_FAILED",
    "TASK_STATE_CANCELED",
    "TASK_STATE_REJECTED",
  ].includes(task.status.state);
}

export function isInterruptedTask(task: A2aTaskRecord): boolean {
  return (
    task.status.state === "TASK_STATE_INPUT_REQUIRED" ||
    task.status.state === "TASK_STATE_AUTH_REQUIRED"
  );
}

function createStatusMessage(contextId: string, text: string): A2aMessageRecord {
  return {
    messageId: randomUUID(),
    contextId,
    role: "ROLE_AGENT",
    parts: [{ text: truncateUtf16Safe(text, A2A_ERROR_MAX_LENGTH) }],
  };
}

function normalizedTimestamp(value: string): string {
  const seconds = new Date(value).toISOString().replace(/\.\d{3}Z$/, "");
  const fraction = (value.match(/\.(\d+)/)?.[1] ?? "").replace(/0+$/, "");
  return `${seconds}.${fraction}`;
}

export class A2aTaskStore {
  readonly #tasks = new Map<string, A2aTaskRecord>();
  readonly #taskOwners = new Map<string, string>();
  readonly #messageTasks = new Map<string, A2aTaskRecord>();
  readonly #taskMessageKeys = new Map<string, string>();
  readonly #terminalTasks = new Map<string, number>();
  readonly #observers = new Map<string, Set<() => void>>();
  readonly #previews = new Map<string, string>();
  readonly #waiters = new Map<string, Set<A2aTaskWaiter>>();

  readonly #writes = new Map<string, Promise<A2aTaskRecord | undefined>>();
  readonly #admissions = new Map<string, Promise<A2aTaskRecord>>();
  readonly #continuations = new Map<string, Promise<A2aTaskRecord>>();
  readonly #continuationMessageKeys = new Map<string, string[]>();
  readonly #identityWrites = new Map<string, Promise<void>>();
  readonly #answeringTasks = new Set<string>();
  readonly #cancelHandlers = new Map<string, () => Promise<void>>();
  readonly #cancellations = new Map<string, A2aTaskCancellation>();

  #lastFinishKey = 0;
  #stopped = false;

  constructor(
    private readonly terminalStore: TerminalStore,
    private readonly activeStore: ActiveStore,
  ) {}

  async restore(): Promise<void> {
    const entries = await this.terminalStore.entries();
    for (const { key, value } of entries) {
      const { task, ownerPeer, messageKey, finishedAt } = value;
      const finishKey = Number(key.split(":")[0]);
      if (!Number.isSafeInteger(finishKey) || finishKey < 0) {
        throw new Error("Invalid persisted A2A terminal task key");
      }
      this.#lastFinishKey = Math.max(this.#lastFinishKey, finishKey);
      if (!key.endsWith(`:${task.id}`) || !isTerminalTask(task) || !Number.isFinite(finishedAt)) {
        throw new Error("Invalid persisted A2A terminal task");
      }
      this.#tasks.set(task.id, task);
      this.#taskOwners.set(task.id, ownerPeer);
      this.#restoreMessageKeys(task, messageKey, value.continuationMessageKeys);
      this.#taskMessageKeys.set(task.id, messageKey);
      this.#terminalTasks.set(task.id, finishedAt);
    }
    this.#pruneTerminalTasks();
    for (const { key, value } of await this.activeStore.entries()) {
      const { task, ownerPeer, messageKey } = value;
      if (
        key !== task.id ||
        task.status.state !== "TASK_STATE_SUBMITTED" ||
        typeof task.contextId !== "string" ||
        typeof ownerPeer !== "string" ||
        typeof messageKey !== "string"
      ) {
        throw new Error("Invalid persisted A2A active task");
      }
      if (this.#tasks.has(task.id)) {
        if (
          this.#taskOwners.get(task.id) !== ownerPeer ||
          this.#taskMessageKeys.get(task.id) !== messageKey
        ) {
          throw new Error("Conflicting persisted A2A task ownership");
        }
        await this.activeStore.delete(task.id);
        continue;
      }
      if (this.#messageTasks.has(messageKey)) {
        throw new Error("Conflicting persisted A2A message identity");
      }
      this.#tasks.set(task.id, task);
      this.#taskOwners.set(task.id, ownerPeer);
      this.#restoreMessageKeys(task, messageKey, value.continuationMessageKeys);
      this.#taskMessageKeys.set(task.id, messageKey);
      await this.fail(
        task.id,
        "Gateway stopped before task completion; execution outcome may be unknown. The task was not automatically retried. Reconcile any tool effects before starting new work.",
      );
    }
  }

  async create(contextId: string, ownerPeer: string, messageId: string): Promise<A2aTaskRecord> {
    if (this.#stopped) {
      throw new Error("A2A task store is stopped");
    }
    this.#pruneTerminalTasks();
    const messageKey = JSON.stringify([ownerPeer, messageId]);
    const admission = this.#admissions.get(messageKey);
    if (admission) {
      return admission;
    }
    const existing = this.#messageTasks.get(messageKey);
    if (existing) {
      return existing;
    }
    const task: A2aTaskRecord = {
      id: randomUUID(),
      contextId,
      status: { state: "TASK_STATE_SUBMITTED", timestamp: new Date().toISOString() },
      artifacts: [],
      history: [],
    };
    this.#tasks.set(task.id, task);
    this.#taskOwners.set(task.id, ownerPeer);
    this.#messageTasks.set(messageKey, task);
    this.#taskMessageKeys.set(task.id, messageKey);
    const write = Promise.resolve().then(async () => {
      try {
        await this.activeStore.register(task.id, {
          task: structuredClone(task),
          ownerPeer,
          messageKey,
        });
      } catch (error) {
        if (
          error instanceof Error &&
          "code" in error &&
          (error.code === "PLUGIN_STATE_LIMIT_EXCEEDED" ||
            error.code === "PLUGIN_STATE_INVALID_INPUT")
        ) {
          this.#tasks.delete(task.id);
          this.#taskOwners.delete(task.id);
          this.#messageTasks.delete(messageKey);
          this.#taskMessageKeys.delete(task.id);
          this.#admissions.delete(messageKey);
        }
        throw error;
      }
      return task;
    });
    this.#admissions.set(messageKey, write);
    return write;
  }

  async continue(
    taskId: string,
    ownerPeer: string,
    messageId: string,
    answer: (questionId: string) => Promise<void>,
  ): Promise<A2aTaskRecord> {
    const task = this.get(taskId, ownerPeer);
    if (!task) {
      throw new A2aProtocolError(-32001, "Task not found");
    }
    const key = JSON.stringify([ownerPeer, messageId]);
    const existing = this.#messageTasks.get(key);
    if (existing && existing !== task) {
      throw new A2aProtocolError(-32602, "Message ID is already bound to another task");
    }
    const pending = this.#continuations.get(key);
    if (pending) {
      return pending;
    }
    if (existing) {
      return task;
    }
    if (
      this.#stopped ||
      task.status.state !== "TASK_STATE_INPUT_REQUIRED" ||
      this.#writes.has(taskId) ||
      this.#answeringTasks.has(taskId) ||
      this.#cancellations.has(taskId)
    ) {
      throw new A2aProtocolError(
        -32004,
        "Task is not accepting an answer; read its current status",
      );
    }
    const questionId = task.status.message?.messageId;
    if (!questionId) {
      throw new A2aProtocolError(-32004, "Task has no answerable question");
    }
    const keys = this.#continuationMessageKeys.get(taskId) ?? [];
    keys.push(key);
    this.#continuationMessageKeys.set(taskId, keys);
    this.#messageTasks.set(key, task);
    this.#answeringTasks.add(taskId);
    const write = Promise.resolve().then(async () => {
      try {
        await this.activeStore.register(taskId, {
          task: {
            id: task.id,
            contextId: task.contextId,
            status: { state: "TASK_STATE_SUBMITTED", timestamp: task.status.timestamp },
            history: [],
            artifacts: [],
          },
          ownerPeer,
          messageKey: this.#taskMessageKeys.get(taskId)!,
          continuationMessageKeys: [...keys],
        });
      } catch (error) {
        if (this.#isDefiniteStateFailure(error)) {
          keys.splice(keys.indexOf(key), 1);
          this.#messageTasks.delete(key);
          this.#continuations.delete(key);
        }
        throw error;
      }
    });
    this.#identityWrites.set(
      taskId,
      write.catch((error: unknown) => {
        if (!this.#isDefiniteStateFailure(error)) {
          throw error;
        }
      }),
    );
    void this.#identityWrites.get(taskId)!.catch(() => undefined);
    const continuation = write
      .then(async () => {
        if (
          this.#stopped ||
          this.#writes.has(taskId) ||
          this.#cancellations.has(taskId) ||
          task.status.state !== "TASK_STATE_INPUT_REQUIRED" ||
          task.status.message?.messageId !== questionId
        ) {
          throw new A2aProtocolError(-32004, "Task question is no longer current");
        }
        await answer(questionId);
        return task;
      })
      .finally(() => {
        this.#answeringTasks.delete(taskId);
      });
    this.#continuations.set(key, continuation);
    return continuation;
  }

  #isDefiniteStateFailure(error: unknown): boolean {
    return (
      error instanceof Error &&
      "code" in error &&
      (error.code === "PLUGIN_STATE_LIMIT_EXCEEDED" || error.code === "PLUGIN_STATE_INVALID_INPUT")
    );
  }

  #restoreMessageKeys(
    task: A2aTaskRecord,
    messageKey: string,
    continuationKeys: string[] = [],
  ): void {
    if (
      !Array.isArray(continuationKeys) ||
      continuationKeys.some((key) => typeof key !== "string")
    ) {
      throw new Error("Invalid persisted A2A continuation identity");
    }
    for (const key of [messageKey, ...continuationKeys]) {
      if (this.#messageTasks.has(key) && this.#messageTasks.get(key)?.id !== task.id) {
        throw new Error("Conflicting persisted A2A message identity");
      }
      this.#messageTasks.set(key, task);
    }
    this.#continuationMessageKeys.set(task.id, continuationKeys);
  }

  getByMessage(ownerPeer: string, messageId: string): A2aTaskRecord | undefined {
    this.#pruneTerminalTasks();
    return this.#messageTasks.get(JSON.stringify([ownerPeer, messageId]));
  }

  get(taskId: string, ownerPeer: string): A2aTaskRecord | undefined {
    this.#pruneTerminalTasks();
    if (this.#taskOwners.get(taskId) !== ownerPeer) {
      return undefined;
    }
    return this.#tasks.get(taskId);
  }

  list(ownerPeer: string, params: A2aListTasksParams, maxResultBytes: number) {
    this.#pruneTerminalTasks();
    const status = params.status === "TASK_STATE_UNSPECIFIED" ? undefined : params.status;
    const minimumTimestamp = params.statusTimestampAfter
      ? normalizedTimestamp(params.statusTimestampAfter)
      : undefined;
    const scope = JSON.stringify([
      ownerPeer,
      params.contextId || null,
      status ?? null,
      minimumTimestamp ?? null,
    ]);
    const after = readA2aPageToken(params.pageToken, scope);
    const matching = [...this.#tasks.values()]
      .filter(
        (task) =>
          this.#taskOwners.get(task.id) === ownerPeer &&
          (!params.contextId || task.contextId === params.contextId) &&
          (!status || task.status.state === status) &&
          (minimumTimestamp === undefined ||
            normalizedTimestamp(task.status.timestamp) >= minimumTimestamp),
      )
      .map((task) => ({ task, key: `${new Date(task.status.timestamp).toISOString()}/${task.id}` }))
      .toSorted((a, b) => (a.key > b.key ? -1 : a.key < b.key ? 1 : 0));
    const remaining = matching.filter((entry) => after === undefined || entry.key < after);
    const page = {
      tasks: [] as (Omit<A2aTaskRecord, "artifacts" | "history"> &
        Partial<Pick<A2aTaskRecord, "artifacts" | "history">>)[],
      nextPageToken: "",
      pageSize: params.pageSize,
      totalSize: matching.length,
    };
    let taskBytes = 0;
    for (const { task, key } of remaining.slice(0, params.pageSize)) {
      const { artifacts, history, ...record } = task;
      const projected = {
        ...record,
        ...(params.includeArtifacts ? { artifacts } : {}),
        ...(params.historyLength === 0
          ? {}
          : {
              history:
                params.historyLength === undefined ? history : history.slice(-params.historyLength),
            }),
      };
      const nextPageToken =
        remaining.length > page.tasks.length + 1 ? createA2aPageToken(scope, key) : "";
      const size = Buffer.byteLength(JSON.stringify(projected));
      const envelopeBytes = Buffer.byteLength(
        JSON.stringify({ ...page, tasks: [], nextPageToken }),
      );
      if (
        page.tasks.length > 0 &&
        envelopeBytes + taskBytes + size + page.tasks.length > maxResultBytes
      ) {
        break;
      }
      taskBytes += size;
      page.tasks.push(structuredClone(projected));
      page.nextPageToken = nextPageToken;
    }
    return page;
  }

  start(taskId: string): A2aTaskRecord | undefined {
    const task = this.#tasks.get(taskId);
    if (this.#stopped || task?.status.state !== "TASK_STATE_SUBMITTED") {
      return undefined;
    }
    task.status = { state: "TASK_STATE_WORKING", timestamp: new Date().toISOString() };
    return task;
  }

  bindCancellation(taskId: string, cancel: () => Promise<void>): () => void {
    this.#cancelHandlers.set(taskId, cancel);
    return () => {
      if (this.#cancelHandlers.get(taskId) === cancel) {
        this.#cancelHandlers.delete(taskId);
      }
    };
  }

  async cancel(taskId: string, ownerPeer: string): Promise<A2aTaskRecord> {
    const task = this.get(taskId, ownerPeer);
    if (!task) {
      throw new A2aProtocolError(-32001, "Task not found");
    }
    let pending = this.#cancellations.get(taskId);
    if (!pending) {
      const cancel = this.#cancelHandlers.get(taskId);
      if (this.#stopped || isTerminalTask(task) || this.#writes.has(taskId) || !cancel) {
        throw new A2aProtocolError(-32002, "Task cannot be canceled");
      }
      const cancellation: A2aTaskCancellation = {
        settled: Promise.resolve()
          .then(async () => {
            await cancel();
            await this.#finishWithMessage(taskId, "TASK_STATE_CANCELED", "Task execution stopped");
            if (task.status.state !== "TASK_STATE_CANCELED") {
              throw new A2aProtocolError(
                -32002,
                "Task stopped without a confirmed cancellation result",
              );
            }
            return task;
          })
          .catch(async (error: unknown) => {
            this.#cancellations.delete(taskId);
            if (cancellation.outcome && !isTerminalTask(task) && !this.#stopped) {
              await this.#finishTask(task, cancellation.outcome);
            }
            throw error;
          })
          .finally(() => {
            this.#cancellations.delete(taskId);
          }),
      };
      pending = cancellation;
      this.#cancellations.set(taskId, pending);
    }
    return raceWithTimeout(pending.settled, 10_000, () => {
      throw new A2aProtocolError(
        -32002,
        "Stop requested but not yet confirmed; read the task status",
      );
    });
  }

  interrupt(
    taskId: string,
    state: "TASK_STATE_INPUT_REQUIRED" | "TASK_STATE_AUTH_REQUIRED",
    text: string,
    messageId: string = randomUUID(),
  ): A2aTaskRecord | undefined {
    const task = this.#tasks.get(taskId);
    if (
      this.#stopped ||
      !task ||
      isTerminalTask(task) ||
      this.#writes.has(taskId) ||
      this.#cancellations.has(taskId)
    ) {
      return undefined;
    }
    task.status = {
      state,
      timestamp: new Date().toISOString(),
      message: {
        messageId,
        contextId: task.contextId,
        taskId,
        role: "ROLE_AGENT",
        parts: [{ text: truncateUtf16Safe(text, 128 * 1024) }],
      },
    };
    this.#notify(taskId);
    this.#resolveWaiters(task);
    return task;
  }

  resume(taskId: string, interruptionMessageId?: string): A2aTaskRecord | undefined {
    const task = this.#tasks.get(taskId);
    if (
      this.#stopped ||
      !task ||
      !isInterruptedTask(task) ||
      this.#writes.has(taskId) ||
      this.#cancellations.has(taskId)
    ) {
      return undefined;
    }
    if (
      interruptionMessageId !== undefined &&
      (!("message" in task.status) || task.status.message?.messageId !== interruptionMessageId)
    ) {
      return undefined;
    }
    task.status = { state: "TASK_STATE_WORKING", timestamp: new Date().toISOString() };
    this.#notify(taskId);
    return task;
  }

  // Previews are transient projections. Only the existing terminal writer commits results.
  preview(taskId: string, text: string): void {
    const task = this.#tasks.get(taskId);
    if (!task || isTerminalTask(task) || this.#writes.has(taskId)) {
      return;
    }
    this.#previews.set(taskId, truncateUtf16Safe(text, 128 * 1024));
    this.#notify(taskId);
  }

  snapshot(task: A2aTaskRecord): A2aTaskRecord {
    const text = this.#previews.get(task.id);
    return text === undefined
      ? task
      : {
          ...task,
          artifacts: [{ artifactId: `${task.id}:reply`, parts: [{ text }] }],
        };
  }

  observe(task: A2aTaskRecord, listener: () => void): () => void {
    const observers = this.#observers.get(task.id) ?? new Set<() => void>();
    observers.add(listener);
    this.#observers.set(task.id, observers);
    return () => {
      observers.delete(listener);
      if (observers.size === 0) {
        this.#observers.delete(task.id);
      }
    };
  }

  #notify(taskId: string): void {
    for (const listener of this.#observers.get(taskId) ?? []) {
      listener();
    }
  }

  async complete(
    taskId: string,
    text: string | undefined,
    files: readonly A2aMessagePart[] = [],
  ): Promise<A2aTaskRecord | undefined> {
    const task = this.#tasks.get(taskId);
    if (!task || isTerminalTask(task)) {
      return task;
    }
    const terminal = { ...task };
    if (text?.trim() || files.length) {
      terminal.artifacts = [
        { artifactId: `${task.id}:reply`, parts: [...(text?.trim() ? [{ text }] : []), ...files] },
      ];
    }
    // Reserve room for the durable wrapper and JSON-RPC envelope, including base64 expansion.
    if (
      files.some((part) => "raw" in part) &&
      Buffer.byteLength(JSON.stringify(terminal)) > 768 * 1024
    ) {
      terminal.artifacts = [
        {
          artifactId: `${task.id}:reply`,
          parts: [
            ...(text?.trim() ? [{ text }] : []),
            { text: "[A2A attachments omitted: the task exceeds the inline result budget.]" },
          ],
        },
      ];
    }
    terminal.status = {
      state: "TASK_STATE_COMPLETED",
      timestamp: new Date().toISOString(),
      ...(!text?.trim() && files.length === 0
        ? { message: createStatusMessage(task.contextId, "Agent completed without reply text") }
        : {}),
    };
    return this.#finishTask(task, terminal);
  }

  async fail(taskId: string, error: unknown): Promise<A2aTaskRecord | undefined> {
    const reason = error instanceof Error ? error.message : String(error);
    return this.#finishWithMessage(taskId, "TASK_STATE_FAILED", reason);
  }

  async reject(taskId: string, reason: string): Promise<A2aTaskRecord | undefined> {
    return this.#finishWithMessage(taskId, "TASK_STATE_REJECTED", reason);
  }

  wait(task: A2aTaskRecord, timeoutMs: number): Promise<A2aTaskRecord> {
    if (isTerminalTask(task) || isInterruptedTask(task)) {
      return Promise.resolve(task);
    }
    const taskId = task.id;
    const completed = createDeferred<A2aTaskRecord>();
    const waiters = this.#waiters.get(taskId) ?? new Set<A2aTaskWaiter>();
    waiters.add(completed.resolve);
    this.#waiters.set(taskId, waiters);
    return raceWithTimeout(completed.promise, timeoutMs, () => task).finally(() => {
      waiters.delete(completed.resolve);
      if (waiters.size === 0 && this.#waiters.get(taskId) === waiters) {
        this.#waiters.delete(taskId);
      }
    });
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    await Promise.allSettled(this.#admissions.values());
    const results = await Promise.allSettled(
      [...this.#tasks.values()].map((task) =>
        this.fail(task.id, "A2A channel stopped before completing the task"),
      ),
    );
    const failure = results.find((result) => result.status === "rejected");
    if (failure?.status === "rejected") {
      throw failure.reason;
    }
    this.#previews.clear();
    this.#observers.clear();
    this.#writes.clear();
    this.#admissions.clear();
    this.#continuations.clear();
    this.#continuationMessageKeys.clear();
    this.#identityWrites.clear();
    this.#answeringTasks.clear();
    this.#cancelHandlers.clear();
    this.#messageTasks.clear();
    this.#taskMessageKeys.clear();
    this.#terminalTasks.clear();
    this.#taskOwners.clear();
    this.#tasks.clear();
  }

  async #finishWithMessage(
    taskId: string,
    state: "TASK_STATE_FAILED" | "TASK_STATE_REJECTED" | "TASK_STATE_CANCELED",
    reason: string,
  ): Promise<A2aTaskRecord | undefined> {
    const task = this.#tasks.get(taskId);
    if (!task || isTerminalTask(task)) {
      return task;
    }
    const terminal = { ...task };
    terminal.status = {
      state,
      timestamp: new Date().toISOString(),
      message: createStatusMessage(task.contextId, reason),
    };
    return this.#finishTask(task, terminal);
  }

  #finishTask(task: A2aTaskRecord, terminal: A2aTaskRecord): Promise<A2aTaskRecord | undefined> {
    const cancellation = this.#cancellations.get(task.id);
    if (!this.#stopped && cancellation && terminal.status.state !== "TASK_STATE_CANCELED") {
      cancellation.outcome ??= terminal;
      return Promise.resolve(task);
    }
    const existing = this.#writes.get(task.id);
    if (existing) {
      return existing;
    }
    const finishedAt = Date.now();
    this.#lastFinishKey = Math.max(finishedAt, this.#lastFinishKey + 1);
    const key = `${String(this.#lastFinishKey).padStart(16, "0")}:${task.id}`;
    const write = (async () => {
      await this.#identityWrites.get(task.id);
      let persisted = false;
      try {
        await this.terminalStore.register(
          key,
          {
            task: terminal,
            ownerPeer: this.#taskOwners.get(task.id)!,
            messageKey: this.#taskMessageKeys.get(task.id)!,
            ...(this.#continuationMessageKeys.has(task.id)
              ? { continuationMessageKeys: this.#continuationMessageKeys.get(task.id)! }
              : {}),
            finishedAt,
          },
          { ttlMs: Math.max(1, finishedAt + A2A_TERMINAL_RETENTION_MS - Date.now()) },
        );
        persisted = true;
      } catch (error) {
        if (
          !(error instanceof Error) ||
          !("code" in error) ||
          (error.code !== "PLUGIN_STATE_LIMIT_EXCEEDED" &&
            error.code !== "PLUGIN_STATE_INVALID_INPUT")
        ) {
          throw error;
        }
        terminal.status = {
          state: "TASK_STATE_FAILED",
          timestamp: new Date().toISOString(),
          message: createStatusMessage(
            task.contextId,
            `A2A terminal result could not be stored; task identity is retained for recovery (${error.code})`,
          ),
        };
      }
      if (persisted) {
        await this.activeStore.delete(task.id);
      }
      Object.assign(task, terminal);
      this.#previews.delete(task.id);
      this.#notify(task.id);
      if (persisted) {
        this.#terminalTasks.set(task.id, finishedAt);
      }
      this.#resolveWaiters(task);
      this.#pruneTerminalTasks();
      return task;
    })();
    this.#writes.set(task.id, write);
    return write;
  }

  #resolveWaiters(task: A2aTaskRecord): void {
    const waiters = this.#waiters.get(task.id);
    this.#waiters.delete(task.id);
    for (const resolve of waiters ?? []) {
      resolve(task);
    }
  }

  #pruneTerminalTasks(): void {
    const expiresBefore = Date.now() - A2A_TERMINAL_RETENTION_MS;
    for (const [taskId, finishedAt] of this.#terminalTasks) {
      if (finishedAt > expiresBefore && this.#terminalTasks.size <= A2A_TERMINAL_MAX_TASKS) {
        break;
      }
      const messageKey = this.#taskMessageKeys.get(taskId);
      if (messageKey !== undefined) {
        this.#messageTasks.delete(messageKey);
        this.#admissions.delete(messageKey);
        this.#taskMessageKeys.delete(taskId);
      }
      for (const key of this.#continuationMessageKeys.get(taskId) ?? []) {
        this.#messageTasks.delete(key);
        this.#continuations.delete(key);
      }
      this.#continuationMessageKeys.delete(taskId);
      this.#identityWrites.delete(taskId);
      this.#writes.delete(taskId);
      this.#terminalTasks.delete(taskId);
      this.#taskOwners.delete(taskId);
      this.#tasks.delete(taskId);
    }
  }
}
