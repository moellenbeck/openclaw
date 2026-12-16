import { afterEach, expect, it, vi } from "vitest";
import { sendA2aChannelFiles } from "./outbound-files.js";
import { sendA2aChannelText } from "./outbound.js";
import { clearA2aTaskReadReceipts } from "./task-receipts.js";

function requestBody(value: unknown): string {
  if (typeof value !== "string") {
    throw new Error("Expected a JSON request string");
  }
  return value;
}

const cfg = {
  channels: {
    a2a: {
      allowRawFiles: true,
      peers: { alpha: { url: "https://peer.example/a2a", outboundToken: "synthetic" } },
    },
  },
};
afterEach(() => {
  vi.restoreAllMocks();
  clearA2aTaskReadReceipts();
});
it("denies disabled, remote, oversized, and unknown-peer sends before peer I/O", async () => {
  const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected peer I/O"));
  const readFile = vi.fn(async () => Buffer.from("native read"));
  const params = {
    cfg,
    to: "alpha",
    text: "",
    mediaUrls: ["/workspace/file.txt"],
    mediaAccess: { localRoots: ["/workspace"], readFile },
  };
  await expect(
    sendA2aChannelFiles({
      ...params,
      cfg: { channels: { a2a: { ...cfg.channels.a2a, allowRawFiles: false } } },
    }),
  ).rejects.toThrow("allowRawFiles");
  await expect(sendA2aChannelFiles({ ...params, to: "unknown" })).rejects.toThrow();
  for (const source of [
    "https://example.com/file",
    "MEDIA:https://example.com/file",
    "file://remote/file",
    "//remote/file",
  ]) {
    await expect(
      sendA2aChannelFiles({ ...params, mediaUrls: [...params.mediaUrls, source] }),
    ).rejects.toThrow();
  }
  expect(readFile).not.toHaveBeenCalled();
  readFile.mockResolvedValue(Buffer.alloc(128 * 1024 + 1));
  await expect(sendA2aChannelFiles(params)).rejects.toThrow();
  await expect(
    sendA2aChannelText({ cfg, to: "alpha", text: "x".repeat(1024 * 1024) }),
  ).rejects.toThrow("1 MiB");
  await expect(
    sendA2aChannelText({
      cfg,
      to: "alpha",
      text: "",
      files: [{ url: "https://example.com/file" }],
    }),
  ).rejects.toThrow("URL");
  expect(fetch).not.toHaveBeenCalled();
});
it("uses the native granted reader and sends canonical raw bytes without URL publication", async () => {
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
    const request = JSON.parse(requestBody(init?.body));
    return Response.json({
      jsonrpc: "2.0",
      id: request.id,
      result: { task: { id: "raw-task", status: { state: "TASK_STATE_COMPLETED" } } },
    });
  });
  const readFile = vi.fn(async () => Buffer.from("native read"));
  await sendA2aChannelFiles({
    cfg,
    to: "alpha",
    text: "caption",
    mediaUrls: ["/workspace/file.txt"],
    mediaAccess: { localRoots: ["/workspace"], readFile },
  });
  expect(readFile).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(JSON.parse(requestBody(fetch.mock.calls[0]![1]?.body)).params.message.parts).toEqual([
    { text: "caption" },
    {
      raw: Buffer.from("native read").toString("base64"),
      filename: "file.txt",
      mediaType: "text/plain",
    },
  ]);
});
