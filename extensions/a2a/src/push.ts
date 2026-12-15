import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { PluginStateKeyedStore } from "openclaw/plugin-sdk/plugin-state-runtime";
import type { PluginRuntime } from "openclaw/plugin-sdk/runtime-store";
import {
  fetchWithSsrFGuard,
  resolvePinnedHostnameWithPolicy,
  resolveSsrFPolicyForUrl,
  ssrfPolicyFromHttpBaseUrlAllowedOrigin,
} from "openclaw/plugin-sdk/ssrf-runtime";
import { createA2aPageToken, readA2aPageToken } from "./pagination.js";
import { A2aProtocolError, type A2aPushConfig } from "./protocol.js";
import type { A2aTaskStore } from "./task-store.js";
import type { ResolvedA2aChannelAccount } from "./types.js";

type StoredPush = {
  config: A2aPushConfig;
  ownerPeer: string;
  expiresAt: number;
  delivered?: string;
};
export type A2aPushStore = Pick<
  PluginStateKeyedStore<StoredPush, 2>,
  "entries" | "register" | "delete"
>;
type Entry = {
  value: StoredPush;
  controller: AbortController;
  unsubscribe: () => void;
  running?: Promise<void>;
  requested?: string;
};
const keyOf = (config: Pick<A2aPushConfig, "taskId" | "id">) =>
  JSON.stringify([config.taskId, config.id]);

export function openA2aPushStore(runtime: PluginRuntime, accountId: string): A2aPushStore {
  return runtime.state.openKeyedStoreV2<StoredPush>({
    namespace: `a2a-push-${accountId}`,
    maxEntries: 500,
    overflowPolicy: "reject-new",
    defaultTtlMs: 24 * 60 * 60 * 1000,
  });
}

export class A2aPushNotifications {
  readonly #entries = new Map<string, Entry>();
  readonly #pending = new Set<Entry>();
  #active = 0;
  #stopped = false;
  #mutations: Promise<unknown> = Promise.resolve();
  #expiryTimer?: ReturnType<typeof setInterval>;

  constructor(
    private readonly durable: A2aPushStore,
    private readonly tasks: A2aTaskStore,
    private readonly account: ResolvedA2aChannelAccount,
    private readonly warn: (message: string) => void,
  ) {}

  #exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.#mutations.then(operation);
    this.#mutations = result.catch(() => {});
    return result;
  }

  #policy(peer: string) {
    const url = this.account.config.peers?.[peer]?.url;
    return url ? ssrfPolicyFromHttpBaseUrlAllowedOrigin(url) : undefined;
  }

  async validate(config: Pick<A2aPushConfig, "url">, peer: string) {
    const url = new URL(config.url);
    try {
      await resolvePinnedHostnameWithPolicy(url.hostname, {
        policy: resolveSsrFPolicyForUrl(url, this.#policy(peer)),
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new A2aProtocolError(-32602, "Push URL is not an allowed reachable HTTP target");
    }
  }

  async restore() {
    for (const { key, value } of await this.durable.entries()) {
      if (key !== keyOf(value.config)) {
        throw new Error("Invalid persisted A2A push configuration key");
      }
      if (value.expiresAt <= Date.now() || !this.tasks.get(value.config.taskId, value.ownerPeer)) {
        await this.durable.delete(key);
        continue;
      }
      this.#attach(value);
    }
    this.#expiryTimer = setInterval(() => {
      void this.#exclusive(() => this.#prune()).catch(() =>
        this.warn("A2A push expiry cleanup failed"),
      );
    }, 60_000);
    this.#expiryTimer.unref();
  }

  #attach(value: StoredPush) {
    const task = this.tasks.get(value.config.taskId, value.ownerPeer);
    if (!task) {
      throw new A2aProtocolError(-32001, "Task not found");
    }
    const entry: Entry = { value, controller: new AbortController(), unsubscribe: () => {} };
    entry.unsubscribe = this.tasks.observe(task, () => this.#schedule(entry));
    this.#entries.set(keyOf(value.config), entry);
    this.#schedule(entry);
  }

  async create(config: A2aPushConfig, peer: string): Promise<A2aPushConfig> {
    await this.validate(config, peer);
    return this.#exclusive(async () => {
      await this.#prune();
      this.#requireTask(config.taskId, peer);
      if (this.#stopped) {
        throw new A2aProtocolError(-32000, "A2A push service is stopping");
      }
      const existing = this.#entries.get(keyOf(config));
      if (existing) {
        if (JSON.stringify(existing.value.config) !== JSON.stringify(config)) {
          throw new A2aProtocolError(
            -32602,
            "Push configuration id already exists; delete it before replacement",
          );
        }
        return existing.value.config;
      }
      if (
        this.#entries.size >= 500 ||
        [...this.#entries.values()].filter((entry) => entry.value.config.taskId === config.taskId)
          .length >= 4
      ) {
        throw new A2aProtocolError(-32000, "A2A push configuration capacity reached");
      }
      const value: StoredPush = {
        config: structuredClone(config),
        ownerPeer: peer,
        expiresAt: Date.now() + 24 * 60 * 60 * 1000,
      };
      await this.durable.register(keyOf(config), value);
      this.#attach(value);
      return value.config;
    });
  }

  #requireTask(taskId: string, peer: string) {
    const task = this.tasks.get(taskId, peer);
    if (!task) {
      throw new A2aProtocolError(-32001, "Task not found");
    }
    return task;
  }

  get(taskId: string, id: string, peer: string) {
    this.#requireTask(taskId, peer);
    const entry = this.#entries.get(keyOf({ taskId, id }));
    if (!entry || entry.value.ownerPeer !== peer || entry.value.expiresAt <= Date.now()) {
      throw new A2aProtocolError(-32001, "Push configuration not found");
    }
    return structuredClone(entry.value.config);
  }

  list(taskId: string, peer: string, pageSize: number, pageToken?: string) {
    this.#requireTask(taskId, peer);
    const scope = JSON.stringify([peer, taskId]);
    const after = readA2aPageToken(pageToken, scope);
    const configs = [...this.#entries.values()]
      .filter(
        (entry) =>
          entry.value.ownerPeer === peer &&
          entry.value.config.taskId === taskId &&
          entry.value.expiresAt > Date.now(),
      )
      .map((entry) => entry.value.config)
      .toSorted((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .filter((config) => after === undefined || config.id > after);
    const page = configs.slice(0, pageSize);
    return {
      configs: structuredClone(page),
      nextPageToken: configs.length > pageSize ? createA2aPageToken(scope, page.at(-1)!.id) : "",
    };
  }

  delete(taskId: string, id: string, peer: string) {
    return this.#exclusive(async () => {
      this.get(taskId, id, peer);
      await this.#remove(this.#entries.get(keyOf({ taskId, id }))!);
      return {};
    });
  }

  async #remove(entry: Entry) {
    entry.controller.abort();
    entry.unsubscribe();
    this.#pending.delete(entry);
    await entry.running;
    await this.durable.delete(keyOf(entry.value.config));
    this.#entries.delete(keyOf(entry.value.config));
  }

  async #prune() {
    for (const entry of this.#entries.values()) {
      if (
        entry.value.expiresAt <= Date.now() ||
        !this.tasks.get(entry.value.config.taskId, entry.value.ownerPeer)
      ) {
        await this.#remove(entry);
      }
    }
  }

  #schedule(entry: Entry) {
    if (this.#stopped || entry.controller.signal.aborted || entry.value.expiresAt <= Date.now()) {
      return;
    }
    const task = this.tasks.get(entry.value.config.taskId, entry.value.ownerPeer);
    if (!task) {
      return;
    }
    const fingerprint = createHash("sha256").update(JSON.stringify({ task })).digest("hex");
    if (fingerprint === entry.requested) {
      return;
    }
    entry.requested = fingerprint;
    this.#pending.add(entry);
    this.#pump();
  }

  #pump() {
    if (this.#stopped) {
      return;
    }
    for (const entry of this.#pending) {
      if (this.#active >= 4) {
        break;
      }
      if (entry.running) {
        continue;
      }
      this.#pending.delete(entry);
      this.#active++;
      entry.running = this.#deliver(entry)
        .catch(() => {
          if (!entry.controller.signal.aborted) {
            this.warn(`A2A push delivery failed for task ${entry.value.config.taskId}`);
          }
        })
        .finally(() => {
          entry.running = undefined;
          this.#active--;
          this.#pump();
        });
    }
  }

  async #deliver(entry: Entry) {
    const { config, ownerPeer } = entry.value;
    const signal = entry.controller.signal;
    const task = this.tasks.get(config.taskId, ownerPeer);
    if (!task) {
      return;
    }
    const body = JSON.stringify({ task });
    const fingerprint = createHash("sha256").update(body).digest("hex");
    if (entry.value.delivered === fingerprint) {
      return;
    }
    for (let attempt = 0; attempt < 5; attempt++) {
      signal.throwIfAborted();
      if (entry.value.expiresAt <= Date.now() || fingerprint !== entry.requested) {
        return;
      }
      try {
        const { response, release } = await fetchWithSsrFGuard({
          url: config.url,
          policy: this.#policy(ownerPeer),
          signal,
          timeoutMs: 10_000,
          maxRedirects: 0,
          auditContext: "a2a.push",
          init: {
            method: "POST",
            headers: {
              "content-type": "application/json",
              ...(config.token ? { "X-A2A-Notification-Token": config.token } : {}),
              ...(config.authentication
                ? {
                    Authorization: `${config.authentication.scheme} ${config.authentication.credentials}`,
                  }
                : {}),
            },
            body,
          },
        });
        try {
          if (!response.ok) {
            throw new Error("Push endpoint rejected notification");
          }
        } finally {
          await response.body?.cancel();
          await release();
        }
        signal.throwIfAborted();
        const value = { ...entry.value, delivered: fingerprint };
        await this.durable.register(keyOf(config), value, {
          ttlMs: Math.max(1, value.expiresAt - Date.now()),
        });
        entry.value = value;
        return;
      } catch (error) {
        signal.throwIfAborted();
        if (attempt === 4) {
          throw error;
        }
        await delay(1000 * 2 ** attempt, undefined, { signal });
      }
    }
  }

  async stop() {
    this.#stopped = true;
    clearInterval(this.#expiryTimer);
    await this.#mutations;
    for (const entry of this.#entries.values()) {
      entry.controller.abort();
      entry.unsubscribe();
    }
    this.#pending.clear();
    await Promise.allSettled(
      [...this.#entries.values()].flatMap((entry) => (entry.running ? [entry.running] : [])),
    );
  }
}
