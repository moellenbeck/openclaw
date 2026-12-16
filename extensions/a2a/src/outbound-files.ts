import {
  loadOutboundMediaFromUrl,
  type OutboundMediaLoadOptions,
} from "openclaw/plugin-sdk/outbound-media";
import { resolveA2aChannelAccount } from "./accounts.js";
import { resolveA2aLocalMediaSource } from "./media.js";
import {
  admitA2aTask,
  a2aRequestScope,
  sendA2aChannelText,
  type A2aPeerRequest,
} from "./outbound.js";
import {
  A2A_FILE_MAX_BYTES,
  A2A_FILES_MAX_BYTES,
  A2A_FILES_MAX_COUNT,
  type A2aFilePart,
} from "./protocol.js";

export async function sendA2aChannelFiles(
  params: A2aPeerRequest & { text: string; taskId?: string; mediaUrls: readonly string[] } & Pick<
      OutboundMediaLoadOptions,
      "mediaAccess" | "mediaLocalRoots" | "mediaReadFile"
    >,
) {
  params.abortSignal?.throwIfAborted();
  params.assertDirectAdapterHandoff?.();
  if (params.taskId) {
    const admission = admitA2aTask(params, params.taskId);
    admission.release();
  }
  a2aRequestScope(params);
  const account = resolveA2aChannelAccount({ cfg: params.cfg, accountId: params.accountId });
  if (account.config.allowRawFiles !== true) {
    throw new Error("File sends require channels.a2a.allowRawFiles: true");
  }
  if (!params.mediaUrls.length || params.mediaUrls.length > A2A_FILES_MAX_COUNT) {
    throw new Error("An A2A message must contain between one and eight files");
  }
  const sources = params.mediaUrls.map(resolveA2aLocalMediaSource);
  const files: A2aFilePart[] = [];
  let total = 0;
  for (const source of sources) {
    params.abortSignal?.throwIfAborted();
    params.assertDirectAdapterHandoff?.();
    const media = await loadOutboundMediaFromUrl(source, {
      mediaAccess: params.mediaAccess,
      mediaLocalRoots: params.mediaLocalRoots,
      mediaReadFile: params.mediaReadFile,
      maxBytes: A2A_FILE_MAX_BYTES,
      optimizeImages: false,
      requestInit: { signal: params.abortSignal },
    });
    params.abortSignal?.throwIfAborted();
    total += media.buffer.length;
    if (total > A2A_FILES_MAX_BYTES) {
      throw new Error("A2A file bytes exceed the 256 KiB message limit");
    }
    files.push({
      raw: media.buffer.toString("base64"),
      filename: media.fileName ?? "attachment.bin",
      mediaType: media.contentType ?? "application/octet-stream",
    });
  }
  return sendA2aChannelText({ ...params, files });
}
