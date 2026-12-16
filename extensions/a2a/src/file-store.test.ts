import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createPluginRuntimeMock } from "openclaw/plugin-sdk/channel-test-helpers";
import { createPluginBlobStoreForTests } from "openclaw/plugin-sdk/plugin-state-test-runtime";
import { createOpenClawTestState } from "openclaw/plugin-sdk/test-state";
import { expect, it, vi } from "vitest";
import { openA2aFileStore, publishA2aReplyFiles, readA2aFile } from "./file-store.js";

it("uses native scoped reads for raw replies, omits disallowed groups, and retains legacy downloads", async () => {
  const state = await createOpenClawTestState({ label: "a2a-files" });
  const fetch = vi
    .spyOn(globalThis, "fetch")
    .mockRejectedValue(new Error("Unexpected network I/O"));
  try {
    const workspace = path.join(state.root, "workspace");
    await fs.mkdir(workspace, { recursive: true });
    const source = path.join(workspace, "result.txt");
    await fs.writeFile(source, "native file result");
    const params = {
      cfg: { agents: { defaults: { workspace } } },
      agentId: "main",
      allowRawFiles: true,
    };
    const payloads = [
      {
        text: "Result",
        mediaUrl: pathToFileURL(source).href,
        attachments: [{ name: "download.txt", mimeType: "text/plain" }],
      },
    ];
    expect(await publishA2aReplyFiles({ ...params, payloads })).toEqual([
      {
        raw: Buffer.from("native file result").toString("base64"),
        filename: "download.txt",
        mediaType: "text/plain",
      },
    ]);
    for (const mediaUrls of [
      [source, "https://example.com/file"],
      ["/etc/hosts"],
      ["MEDIA:https://example.com/file"],
      ["file://remote/private"],
    ]) {
      expect(await publishA2aReplyFiles({ ...params, payloads: [{ mediaUrls }] })).toEqual([
        { text: expect.stringContaining("attachments omitted") },
      ]);
    }
    expect(await publishA2aReplyFiles({ ...params, allowRawFiles: false, payloads })).toEqual([
      { text: expect.stringContaining("disabled") },
    ]);
    const bounded = path.join(workspace, "bounded.bin");
    await fs.writeFile(bounded, Buffer.alloc(128 * 1024));
    expect(
      await publishA2aReplyFiles({ ...params, payloads: [{ mediaUrls: [bounded, bounded] }] }),
    ).toHaveLength(2);
    expect(
      await publishA2aReplyFiles({
        ...params,
        payloads: [{ mediaUrls: [bounded, bounded, bounded] }],
      }),
    ).toEqual([{ text: expect.stringContaining("256 KiB") }]);
    await fs.writeFile(bounded, Buffer.alloc(128 * 1024 + 1));
    expect(await publishA2aReplyFiles({ ...params, payloads: [{ mediaUrl: bounded }] })).toEqual([
      { text: expect.stringContaining("128 KiB") },
    ]);
    const controller = new AbortController();
    controller.abort();
    await expect(
      publishA2aReplyFiles({ ...params, payloads, signal: controller.signal }),
    ).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();

    const runtime = createPluginRuntimeMock();
    runtime.state.openBlobStore = (options) =>
      createPluginBlobStoreForTests("a2a", options, state.env);
    const store = openA2aFileStore(runtime, "files");
    await store.register("historical", Buffer.from("old download"), {
      ownerPeer: "alpha",
      fileName: "old.txt",
      contentType: "text/plain",
    });
    expect(await readA2aFile(store, "historical", "beta")).toBeUndefined();
    expect(
      Buffer.from(
        (await readA2aFile(openA2aFileStore(runtime, "files"), "historical", "alpha"))!.bytes,
      ).toString(),
    ).toBe("old download");
  } finally {
    vi.restoreAllMocks();
    await state.cleanup();
  }
});
