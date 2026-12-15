import type { PluginRuntime } from "openclaw/plugin-sdk/runtime-store";
import {
  fetchWithSsrFGuard,
  ssrfPolicyFromHttpBaseUrlAllowedOrigin,
} from "openclaw/plugin-sdk/ssrf-runtime";
import type { A2aFilePart } from "./protocol.js";
import type { ResolvedA2aChannelAccount } from "./types.js";

export const A2A_FILE_MAX_BYTES = 10 * 1024 * 1024;

export async function receiveA2aFiles(params: {
  files: readonly A2aFilePart[];
  account: ResolvedA2aChannelAccount;
  peerName: string;
  media: PluginRuntime["channel"]["media"];
  signal?: AbortSignal;
}) {
  const media = [];
  const peer = params.account.config.peers?.[params.peerName];
  for (const file of params.files) {
    params.signal?.throwIfAborted();
    let saved;
    if ("raw" in file) {
      saved = await params.media.saveMediaBuffer(
        Buffer.from(file.raw, "base64"),
        file.mediaType,
        "inbound",
        A2A_FILE_MAX_BYTES,
        file.filename,
        undefined,
        { assertCommitAllowed: () => params.signal?.throwIfAborted() },
      );
    } else {
      const peerOrigin = peer?.url ? new URL(peer.url).origin : undefined;
      const samePeerOrigin = new URL(file.url).origin === peerOrigin;
      if (samePeerOrigin && params.account.unresolvedOutboundPeers.includes(params.peerName)) {
        throw new Error("A2A peer file credentials did not resolve");
      }
      const { response, release } = await fetchWithSsrFGuard({
        url: file.url,
        policy: peer?.url ? ssrfPolicyFromHttpBaseUrlAllowedOrigin(peer.url) : undefined,
        signal: params.signal,
        timeoutMs: 30_000,
        maxRedirects: 0,
        auditContext: "a2a.inbound_file",
        init: {
          headers:
            samePeerOrigin && peer?.outboundToken
              ? { authorization: `Bearer ${peer.outboundToken}` }
              : undefined,
        },
      });
      try {
        saved = await params.media.saveResponseMedia(response, {
          sourceUrl: file.url,
          maxBytes: A2A_FILE_MAX_BYTES,
          readIdleTimeoutMs: 15_000,
          fallbackContentType: file.mediaType,
          subdir: "inbound",
          originalFilename: file.filename,
        });
      } finally {
        await release();
      }
    }
    params.signal?.throwIfAborted();
    media.push({
      path: saved.path,
      ...(saved.contentType ? { contentType: saved.contentType } : {}),
      ...(file.filename ? { fileName: file.filename } : {}),
    });
  }
  return media;
}
