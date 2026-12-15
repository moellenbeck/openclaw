import fs from "node:fs/promises";
import path from "node:path";
import { createPluginRuntimeMock } from "openclaw/plugin-sdk/channel-test-helpers";
import { createPluginBlobStoreForTests } from "openclaw/plugin-sdk/plugin-state-test-runtime";
import { createOpenClawTestState } from "openclaw/plugin-sdk/test-state";
import { expect, it, vi } from "vitest";
import { openA2aFileStore, publishA2aReplyFiles, readA2aFile } from "./file-store.js";

it("keeps hosted reply bytes in the native blob store with peer isolation and scoped file access", async () => {
  const state = await createOpenClawTestState({ label: "a2a-files" });
  try {
    const workspace = path.join(state.root, "workspace");
    await fs.mkdir(workspace, { recursive: true });
    const source = path.join(workspace, "result.txt");
    await fs.writeFile(source, "native file result");
    const runtime = createPluginRuntimeMock();
    runtime.state.openBlobStore = (options) =>
      createPluginBlobStoreForTests("a2a", options, state.env);
    const store = openA2aFileStore(runtime, "files");
    const params = {
      store,
      cfg: { agents: { defaults: { workspace } } },
      agentId: "main",
      ownerPeer: "alpha",
      endpoint: "https://gateway.example/a2a/v1",
    };
    const parts = await publishA2aReplyFiles({
      ...params,
      payloads: [
        {
          text: "Result",
          mediaUrl: source,
          attachments: [{ name: "download.txt", mimeType: "text/plain" }],
        },
      ],
    });
    expect(parts).toMatchObject([{ filename: "download.txt", mediaType: "text/plain" }]);
    const part = parts[0]!;
    if (!("url" in part)) throw new Error("Expected a hosted artifact");
    const id = new URL(part.url).searchParams.get("file")!;
    expect(await readA2aFile(store, id, "beta")).toBeUndefined();
    const reopened = openA2aFileStore(runtime, "files");
    const restored = await readA2aFile(reopened, id, "alpha");
    expect(Buffer.from(restored!.bytes).toString()).toBe("native file result");
    await expect(
      publishA2aReplyFiles({ ...params, payloads: [{ mediaUrl: "/etc/hosts" }] }),
    ).rejects.toThrow();
    const controller = new AbortController();
    const register = store.register.bind(store);
    const written: string[] = [];
    vi.spyOn(store, "register").mockImplementation(async (...args) => {
      await register(...args);
      written.push(args[0]);
      controller.abort();
    });
    await expect(
      publishA2aReplyFiles({
        ...params,
        payloads: [{ mediaUrl: source }],
        signal: controller.signal,
      }),
    ).rejects.toThrow();
    expect(written).toHaveLength(1);
    expect(await store.lookup(written[0]!)).toBeUndefined();
    expect(await readA2aFile(store, id, "alpha")).toBeDefined();
  } finally {
    vi.restoreAllMocks();
    await state.cleanup();
  }
});
