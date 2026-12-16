import {
  loadOutboundMediaFromUrl,
  type OutboundMediaLoadOptions,
} from "openclaw/plugin-sdk/outbound-media";
import { resolveA2aChannelAccount } from "./accounts.js";
import { openA2aFileStore, publishA2aFile } from "./file-store.js";
import { A2A_FILE_MAX_BYTES } from "./media.js";
import { admitA2aTask, sendA2aChannelText, type A2aPeerRequest } from "./outbound.js";
import type { A2aFilePart } from "./protocol.js";
import { getA2aChannelRuntime } from "./runtime.js";

export async function sendA2aChannelFiles(
  params: A2aPeerRequest & {
    text: string;
    taskId?: string;
    mediaUrls: readonly string[];
  } & Pick<OutboundMediaLoadOptions, "mediaAccess" | "mediaLocalRoots" | "mediaReadFile">,
) {
  if (params.taskId) {
    const admission = admitA2aTask(params, params.taskId);
    admission.release();
  }
  if (!params.mediaUrls.length || params.mediaUrls.length > 8) {
    throw new Error("An A2A message must contain between one and eight files");
  }
  const account = resolveA2aChannelAccount({ cfg: params.cfg, accountId: params.accountId });
  const ownerPeer = params.to.replace(/^a2a:/i, "").trim();
  const files: A2aFilePart[] = [];
  let inlineBytes = 0;
  for (const source of params.mediaUrls) {
    params.abortSignal?.throwIfAborted();
    const media = await loadOutboundMediaFromUrl(source, {
      mediaAccess: params.mediaAccess,
      mediaLocalRoots: params.mediaLocalRoots,
      mediaReadFile: params.mediaReadFile,
      maxBytes: A2A_FILE_MAX_BYTES,
      optimizeImages: false,
      requestInit: { signal: params.abortSignal },
    });
    params.abortSignal?.throwIfAborted();
    if (inlineBytes + media.buffer.length <= 512 * 1024) {
      inlineBytes += media.buffer.length;
      files.push({
        raw: media.buffer.toString("base64"),
        filename: media.fileName ?? "attachment.bin",
        mediaType: media.contentType ?? "application/octet-stream",
      });
    } else {
      if (!account.config.advertisedUrl) {
        throw new Error(
          "Large A2A files require channels.a2a.advertisedUrl for authenticated peer downloads",
        );
      }
      params.assertDirectAdapterHandoff?.();
      const { part } = await publishA2aFile({
        store: openA2aFileStore(getA2aChannelRuntime(), account.accountId),
        ownerPeer,
        endpoint: new URL("/a2a/v1", account.config.advertisedUrl).toString(),
        ...media,
      });
      files.push(part);
    }
  }
  return sendA2aChannelText({ ...params, files });
}
