import type {
  ChannelMessageActionAdapter,
  ChannelMessageActionDiscoveryContext,
} from "openclaw/plugin-sdk/channel-contract";
import { resolveA2aChannelAccount } from "./accounts.js";

export const describeMessageTool = ({ cfg, accountId }: ChannelMessageActionDiscoveryContext) => {
  const account = resolveA2aChannelAccount({ cfg, accountId });
  return account.enabled &&
    account.accountId === "default" &&
    Object.values(account.config.peers ?? {}).some((peer) => peer.url)
    ? { actions: ["send", "read"] as const }
    : null;
};

export const a2aMessageActions: ChannelMessageActionAdapter = {
  describeMessageTool,
  providerOwnedReadGates: ["read"],
  readAuthorityActions: ["read"],
  writeAuthorityActions: ["send"],
  resolveExecutionMode: () => "gateway",
  supportsAction: ({ action }) => action === "read",
  prepareSendPayload: ({ payload }) => payload,
  forwardMessageActionSource: true,
  projectSendResult: (result) => ({
    ok: true,
    messageId: result.messageId,
    readAvailable: result.meta?.readAvailable === true,
    a2a: result.meta?.a2a,
  }),
  handleAction: async (ctx) => {
    const { handleA2aTaskAction } = await import("./task-actions.js");
    return handleA2aTaskAction(ctx);
  },
};
