import type { ReplyPayload } from "openclaw/plugin-sdk/reply-payload";
import { z } from "zod";
import { A2aTaskStore, isTerminalTask } from "./task-store.js";

const stores = new Map<string, A2aTaskStore>();
const promptSchema = z.object({ questionId: z.string().min(1), kind: z.enum(["input", "secret"]) });

export function readA2aQuestionPrompt(payload: Pick<ReplyPayload, "channelData">) {
  const parsed = promptSchema.safeParse(payload.channelData?.askUser);
  return parsed.success ? parsed.data : undefined;
}

export function bindA2aQuestionTaskStore(accountId: string, store: A2aTaskStore): () => void {
  if (stores.has(accountId)) {
    throw new Error("A2A question task store is already active for this account");
  }
  stores.set(accountId, store);
  return () => {
    if (stores.get(accountId) === store) {
      stores.delete(accountId);
    }
  };
}

export async function deliverA2aQuestion(params: {
  accountId: string;
  peerName: string;
  replyToId?: string | null;
  payload: ReplyPayload;
  signal?: AbortSignal;
  assertDirectAdapterHandoff?: () => void;
}): Promise<string> {
  const prompt = readA2aQuestionPrompt(params.payload);
  const store = stores.get(params.accountId);
  const task = params.replyToId
    ? store?.getByMessage(params.peerName, params.replyToId)
    : undefined;
  if (!prompt || !store || !task || isTerminalTask(task)) {
    throw new Error("A2A question requires its original active source task");
  }
  const { questionGatewayRuntime } = await import("openclaw/plugin-sdk/question-gateway-runtime");
  params.signal?.throwIfAborted();
  params.assertDirectAdapterHandoff?.();
  if (
    !store.interrupt(
      task.id,
      prompt.kind === "secret" ? "TASK_STATE_AUTH_REQUIRED" : "TASK_STATE_INPUT_REQUIRED",
      params.payload.text ?? "Agent requires input",
      prompt.questionId,
    )
  ) {
    throw new Error("A2A question source task is no longer active");
  }
  questionGatewayRuntime.registerChannelDelivery({
    questionId: prompt.questionId,
    deliveryId: `a2a:${params.accountId}:${task.id}:${prompt.questionId}`,
    finalize: () => {
      store.resume(task.id, prompt.questionId);
    },
  });
  return prompt.questionId;
}
