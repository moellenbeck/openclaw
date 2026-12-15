import {
  createPluginRuntimeMock,
  createStartAccountContext,
} from "openclaw/plugin-sdk/channel-test-helpers";
import type { OpenClawConfig } from "openclaw/plugin-sdk/config-contracts";
import {
  createTestRegistry,
  setActivePluginRegistry,
} from "openclaw/plugin-sdk/plugin-test-runtime";
import { vi } from "vitest";
import * as fileStores from "./file-store.js";
import * as pushStores from "./push.js";
import { setA2aChannelRuntime } from "./runtime.js";
import * as taskStores from "./task-store.js";
import { createTerminalStoreFixture } from "./task-store.test-support.js";
import type { A2aChannelConfig, ResolvedA2aChannelAccount } from "./types.js";

export function createA2aGatewayFixture(
  options: {
    cfg?: OpenClawConfig;
    config?: A2aChannelConfig;
    version?: string;
    terminalStore?: ReturnType<typeof createTerminalStoreFixture>;
  } = {},
) {
  const registry = createTestRegistry([]);
  setActivePluginRegistry(registry);
  const runtime = {
    ...createPluginRuntimeMock(),
    ...(options.version ? { version: options.version } : {}),
  };
  const durable = options.terminalStore ?? createTerminalStoreFixture();
  vi.spyOn(taskStores, "openTerminalStore").mockReturnValue(durable);
  vi.spyOn(taskStores, "openActiveStore").mockReturnValue(durable.active);
  const files = new Map<
    string,
    NonNullable<Awaited<ReturnType<fileStores.A2aFileStore["lookup"]>>>
  >();
  const fileStore: fileStores.A2aFileStore = {
    async register(key, bytes, metadata) {
      files.set(key, {
        key,
        bytes: Uint8Array.from(bytes),
        metadata: structuredClone(metadata),
        sizeBytes: bytes.byteLength,
        createdAt: Date.now(),
      });
    },
    async lookup(key) {
      return files.get(key);
    },
    async delete(key) {
      return files.delete(key);
    },
  };
  vi.spyOn(fileStores, "openA2aFileStore").mockReturnValue(fileStore);
  type PushValue = Parameters<pushStores.A2aPushStore["register"]>[1];
  const pushRows = new Map<string, { key: string; value: PushValue; createdAt: number }>();
  vi.spyOn(pushStores, "openA2aPushStore").mockReturnValue({
    async entries() {
      return structuredClone([...pushRows.values()]);
    },
    async register(key, value) {
      pushRows.set(key, { key, value: structuredClone(value), createdAt: Date.now() });
    },
    async delete(key) {
      return pushRows.delete(key);
    },
  });
  setA2aChannelRuntime(runtime);
  const controller = new AbortController();
  const account: ResolvedA2aChannelAccount = {
    accountId: "default",
    enabled: true,
    configured: true,
    config: options.config ?? { peers: { hermes: { token: "test-token" } } },
    unresolvedPeers: [],
    unresolvedOutboundPeers: [],
  };
  const ctx = createStartAccountContext({
    account,
    cfg: options.cfg,
    abortSignal: controller.signal,
  });
  ctx.channelRuntime = runtime.channel;
  return { registry, controller, account, ctx, fileStore };
}
