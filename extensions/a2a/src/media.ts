import path from "node:path";
import { fileURLToPath } from "node:url";
import type { PluginRuntime } from "openclaw/plugin-sdk/runtime-store";
import {
  A2A_FILE_MAX_BYTES,
  assertA2aFileRetention,
  extractA2aMessageFiles,
  type A2aFilePart,
} from "./protocol.js";
import type { ResolvedA2aChannelAccount } from "./types.js";

export function resolveA2aLocalMediaSource(source: string): string {
  const local = /^file:/i.test(source.trim()) ? fileURLToPath(source.trim()) : source.trim();
  if (!path.isAbsolute(local) || local.startsWith("//") || local.startsWith("\\\\")) {
    throw new Error(
      "A2A raw files require an absolute local path or local file URL; remote URLs are not supported",
    );
  }
  return local;
}

export async function receiveA2aFiles(params: {
  files: readonly A2aFilePart[];
  account: ResolvedA2aChannelAccount;
  peerName: string;
  retentionHours?: number;
  media: PluginRuntime["channel"]["media"];
  signal?: AbortSignal;
}) {
  params.signal?.throwIfAborted();
  const files = extractA2aMessageFiles(
    [...params.files],
    params.account.config.allowRawFiles === true,
  );
  if (files.length) {
    assertA2aFileRetention(params.retentionHours);
  }
  const media = [];
  for (const file of files) {
    params.signal?.throwIfAborted();
    if (!("raw" in file)) {
      throw new Error("Only raw A2A files may be staged");
    }
    const saved = await params.media.saveMediaBuffer(
      Buffer.from(file.raw, "base64"),
      file.mediaType,
      "inbound",
      A2A_FILE_MAX_BYTES,
      file.filename,
      undefined,
      { assertCommitAllowed: () => params.signal?.throwIfAborted() },
    );
    params.signal?.throwIfAborted();
    media.push({
      path: saved.path,
      ...(saved.contentType ? { contentType: saved.contentType } : {}),
      ...(file.filename ? { fileName: file.filename } : {}),
    });
  }
  return media;
}
