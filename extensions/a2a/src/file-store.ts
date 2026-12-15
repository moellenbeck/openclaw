import { randomUUID } from "node:crypto";
import type { OpenClawConfig } from "openclaw/plugin-sdk/config-contracts";
import { getAgentScopedMediaLocalRoots } from "openclaw/plugin-sdk/media-local-roots";
import { loadOutboundMediaFromUrl } from "openclaw/plugin-sdk/outbound-media";
import type { PluginBlobStore } from "openclaw/plugin-sdk/plugin-state-runtime";
import { resolveOutboundMediaUrls, type ReplyPayload } from "openclaw/plugin-sdk/reply-payload";
import type { PluginRuntime } from "openclaw/plugin-sdk/runtime-store";
import { sanitizeUntrustedFileName } from "openclaw/plugin-sdk/security-runtime";
import { A2A_FILE_MAX_BYTES } from "./media.js";
import type { A2aFilePart } from "./protocol.js";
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
    maxBytesPerEntry: A2A_FILE_MAX_BYTES,
    maxBytesPerNamespace: 100 * 1024 * 1024,
    overflowPolicy: "reject-new",
    defaultTtlMs: 24 * 60 * 60 * 1000,
  });
}

export async function publishA2aFile(params: {
  store: A2aFileStore;
  buffer: Buffer;
  fileName?: string;
  contentType?: string;
  ownerPeer: string;
  endpoint: string;
}) {
  const id = randomUUID();
  const fileName = sanitizeUntrustedFileName(params.fileName ?? "attachment.bin", "attachment.bin");
  const contentType = params.contentType ?? "application/octet-stream";
  const url = new URL(params.endpoint);
  url.searchParams.set("file", id);
  await params.store.register(id, params.buffer, {
    ownerPeer: params.ownerPeer,
    fileName,
    contentType,
  });
  return { id, part: { url: url.toString(), filename: fileName, mediaType: contentType } };
}

export async function publishA2aReplyFiles(params: {
  store: A2aFileStore;
  payloads: readonly ReplyPayload[];
  cfg: OpenClawConfig;
  agentId: string;
  ownerPeer: string;
  endpoint: string;
  signal?: AbortSignal;
}): Promise<A2aFilePart[]> {
  const sources = params.payloads
    .filter((payload) => filterA2aReplyPayload(payload) !== null)
    .flatMap((payload) =>
      resolveOutboundMediaUrls(payload).map((source, index) => ({
        source,
        attachment: payload.attachments?.[index],
      })),
    );
  if (sources.length > 8) {
    throw new Error("An A2A reply can contain at most eight files");
  }
  const parts: A2aFilePart[] = [];
  const registered: string[] = [];
  try {
    for (const { source, attachment } of sources) {
      params.signal?.throwIfAborted();
      const media = await loadOutboundMediaFromUrl(source, {
        maxBytes: A2A_FILE_MAX_BYTES,
        mediaLocalRoots: getAgentScopedMediaLocalRoots(params.cfg, params.agentId),
        optimizeImages: false,
        requestInit: { signal: params.signal },
      });
      params.signal?.throwIfAborted();
      const { id, part } = await publishA2aFile({
        ...params,
        ...media,
        fileName: attachment?.name ?? media.fileName,
      });
      registered.push(id);
      parts.push(part);
    }
    params.signal?.throwIfAborted();
    return parts;
  } catch (error) {
    await Promise.allSettled(registered.map((id) => params.store.delete(id)));
    throw error;
  }
}

export async function readA2aFile(store: A2aFileStore, id: string, ownerPeer: string) {
  const entry = await store.lookup(id);
  return entry?.metadata.ownerPeer === ownerPeer ? entry : undefined;
}
