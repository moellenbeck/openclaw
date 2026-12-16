import { createPluginRuntimeMock } from "openclaw/plugin-sdk/channel-test-helpers";
import { expect, it, vi } from "vitest";
import { resolveA2aChannelAccount } from "./accounts.js";
import { receiveA2aFiles } from "./media.js";

it("validates every incoming part before native staging and honors cancellation", async () => {
  const media = createPluginRuntimeMock().channel.media;
  const save = vi.mocked(media.saveMediaBuffer);
  const params = {
    media,
    peerName: "alpha",
    retentionHours: 24,
    account: resolveA2aChannelAccount({ cfg: { channels: { a2a: { allowRawFiles: true } } } }),
  };
  for (const file of [
    { url: "https://example.com/file" },
    { raw: "Zh==" },
    { raw: Buffer.alloc(128 * 1024 + 1).toString("base64") },
  ]) {
    await expect(
      receiveA2aFiles({ ...params, files: [{ raw: "ZmlsZQ==" }, file] }),
    ).rejects.toThrow();
  }
  await expect(
    receiveA2aFiles({
      ...params,
      account: resolveA2aChannelAccount({ cfg: {} }),
      files: [{ raw: "ZmlsZQ==" }],
    }),
  ).rejects.toThrow("allowRawFiles");
  await expect(
    receiveA2aFiles({ ...params, retentionHours: undefined, files: [{ raw: "ZmlsZQ==" }] }),
  ).rejects.toThrow("ttlHours");
  expect(save).not.toHaveBeenCalled();
  const controller = new AbortController();
  save.mockImplementation(async (...args) => {
    controller.abort();
    args[6]?.assertCommitAllowed?.();
    throw new Error("must not commit");
  });
  await expect(
    receiveA2aFiles({ ...params, files: [{ raw: "ZmlsZQ==" }], signal: controller.signal }),
  ).rejects.toThrow();
  expect(save).toHaveBeenCalledTimes(1);
});
