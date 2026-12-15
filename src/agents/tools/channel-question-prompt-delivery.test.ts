import { expect, it, vi } from "vitest";
import { createChannelQuestionPromptDelivery } from "./channel-question-prompt-delivery.js";

const send = vi.hoisted(() => vi.fn(async () => ({ status: "sent" })));
// mock-isolation: Verify source-message binding at the durable message boundary.
vi.mock("../../channels/message/runtime.js", () => ({
  sendDurableMessageBatchCore: send,
  durableMessageBatchMayHaveReachedRecipient: () => true,
}));

it("binds a native question to the inbound source message", async () => {
  const prompt = createChannelQuestionPromptDelivery({
    cfg: {},
    channel: "telegram",
    to: "123",
    accountId: "default",
    replyToId: "incoming-42",
  });
  const payload = { text: "Choose a region", channelData: { askUser: { questionId: "ask_123" } } };
  await prompt?.send(payload);
  expect(send).toHaveBeenCalledWith(
    expect.objectContaining({
      channel: "telegram",
      to: "123",
      accountId: "default",
      replyToId: "incoming-42",
      payloads: [payload],
      durability: "required",
    }),
  );
});
