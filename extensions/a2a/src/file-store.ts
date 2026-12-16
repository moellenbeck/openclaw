import type { OpenClawConfig } from "openclaw/plugin-sdk/config-contracts";
import { getAgentScopedMediaLocalRoots } from "openclaw/plugin-sdk/media-local-roots";
import { loadOutboundMediaFromUrl } from "openclaw/plugin-sdk/outbound-media";
import type { PluginBlobStore } from "openclaw/plugin-sdk/plugin-state-runtime";
import { resolveOutboundMediaUrls, type ReplyPayload } from "openclaw/plugin-sdk/reply-payload";
import type { PluginRuntime } from "openclaw/plugin-sdk/runtime-store";
import { sanitizeUntrustedFileName } from "openclaw/plugin-sdk/security-runtime";
import { resolveA2aLocalMediaSource } from "./media.js";
import {
  A2A_FILE_MAX_BYTES,
  A2A_FILES_MAX_BYTES,
  A2A_FILES_MAX_COUNT,
  type A2aMessagePart,
} from "./protocol.js";
import { filterA2aReplyPayload } from "./reply-payload.js";

type A2aFileMetadata = {
  ownerPeer: string;
  fileName: string;
  contentType: string;
};

export type A2aFileStore = Pick<PluginBlobStore<A2aFileMetadata>, "register" | "lookup" | "delete">;

export function openA2aFileStore(runtime: PluginRuntime, accountId: string): A2aFileStore {
  return runtime.state.openBlobStore<A2aFileMetadata>({
    namespace: `a2a-files-${accountId}`,
    maxEntries: 500,
    // Retain the old store contract for existing peer-owned downloads only.
    maxBytesPerEntry: 10 * 1024 * 1024,
    maxBytesPerNamespace: 100 * 1024 * 1024,
    overflowPolicy: "reject-new",
    defaultTtlMs: 24 * 60 * 60 * 1000,
  });
}

export async function publishA2aReplyFiles(params: {
  payloads: readonly ReplyPayload[];
  cfg: OpenClawConfig;
  agentId: string;
  allowRawFiles: boolean;
  signal?: AbortSignal;
}): Promise<A2aMessagePart[]> {
  params.signal?.throwIfAborted();
  const sources = params.payloads
    .filter((payload) => filterA2aReplyPayload(payload) !== null)
    .flatMap((payload) =>
      resolveOutboundMediaUrls(payload).map((source, index) => ({
        source,
        attachment: payload.attachments?.[index],
      })),
    );
  if (!sources.length) {
    return [];
  }
  const omitted = (reason: string): A2aMessagePart[] => [
    { text: `[A2A attachments omitted: ${reason}.]` },
  ];
  if (!params.allowRawFiles) {
    return omitted("raw file transfer is disabled");
  }
  if (sources.length > A2A_FILES_MAX_COUNT) {
    return omitted("the reply exceeds eight files");
  }
  const parts: A2aMessagePart[] = [];
  let total = 0;
  try {
    // Validate the entire source list before the native loader can read or fetch anything.
    const localSources = sources.map(({ source, attachment }) => ({
      source: resolveA2aLocalMediaSource(source),
      attachment,
    }));
    for (const { source, attachment } of localSources) {
      params.signal?.throwIfAborted();
      const media = await loadOutboundMediaFromUrl(source, {
        maxBytes: A2A_FILE_MAX_BYTES,
        mediaLocalRoots: getAgentScopedMediaLocalRoots(params.cfg, params.agentId),
        optimizeImages: false,
        requestInit: { signal: params.signal },
      });
      params.signal?.throwIfAborted();
      total += media.buffer.length;
      if (total > A2A_FILES_MAX_BYTES) {
        return omitted("the reply exceeds 256 KiB of file bytes");
      }
      parts.push({
        raw: media.buffer.toString("base64"),
        filename: sanitizeUntrustedFileName(
          attachment?.name ?? media.fileName ?? "attachment.bin",
          "attachment.bin",
        ),
        mediaType: media.contentType ?? "application/octet-stream",
      });
    }
    params.signal?.throwIfAborted();
    return parts;
  } catch {
    params.signal?.throwIfAborted();
    // Keep useful reply text, disclose omission, and never leak local paths or publish URLs.
    return omitted("a file is unavailable, disallowed, or exceeds the 128 KiB per-file limit");
  }
}

export async function readA2aFile(store: A2aFileStore, id: string, ownerPeer: string) {
  const entry = await store.lookup(id);
  return entry?.metadata.ownerPeer === ownerPeer ? entry : undefined;
}
