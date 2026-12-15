import { beforeEach, expect, it, vi } from "vitest";
import { questionGatewayRuntime } from "./question-reaction-runtime.js";

const boundary = vi.hoisted(() => ({
  request: vi.fn(),
  authorize: vi.fn(),
  hosted: true,
}));
// mock-isolation: Exercise text resolution at the hosted Gateway and native caller boundary.
vi.mock("../agents/tools/in-process-gateway.js", () => ({
  getInProcessGatewayToolContext: () => (boundary.hosted ? { localEmbedded: false } : undefined),
  bindAgentToolGatewayRequest: () => boundary.request,
}));
// mock-isolation: Authorization remains owned by the native question runtime.
vi.mock("../agents/harness/gateway-question.js", () => ({
  authorizePendingAgentQuestionChannelAnswer: boundary.authorize,
}));
const questionId = "ask_0123456789abcdef0123456789abcdef";
const caller = { channelId: "a2a", accountId: "default", senderId: "alice" };
const request = {
  cfg: {},
  version: 2 as const,
  questionId,
  caller,
  inputText: "region: 2\nname: Demo",
};
const questions = [
  {
    questionId: "region",
    header: "Region",
    question: "Where?",
    options: [{ label: "EU" }, { label: "US" }],
  },
  { questionId: "name", header: "Name", question: "Name?", options: [] },
];
beforeEach(() => {
  vi.clearAllMocks();
  boundary.hosted = true;
  boundary.authorize.mockResolvedValue(true);
  boundary.request
    .mockReset()
    .mockResolvedValueOnce({
      question: { status: "pending", sessionKey: "agent:main:a2a:direct:alice", questions },
    })
    .mockResolvedValue({ status: "answered" });
});

it("resolves all text answers through the native caller check and question validation", async () => {
  await expect(questionGatewayRuntime.resolveText(request)).resolves.toEqual({
    status: "answered",
    questionId,
  });
  expect(boundary.authorize).toHaveBeenCalledWith({
    cfg: {},
    questionId,
    sessionKey: "agent:main:a2a:direct:alice",
    caller,
  });
  expect(boundary.request.mock.calls.map(([call]) => call)).toMatchObject([
    { method: "question.get", params: { id: questionId } },
    {
      method: "question.resolve",
      params: {
        id: questionId,
        answers: { answers: { region: ["US"], name: ["Demo"] } },
        resolvedBy: "alice",
      },
    },
  ]);
});

it("refuses a different native requester before resolving", async () => {
  boundary.authorize.mockResolvedValue(false);
  await expect(questionGatewayRuntime.resolveText(request)).resolves.toEqual({ status: "denied" });
  expect(boundary.request).toHaveBeenCalledOnce();
});

it("never accepts secrets through channel text", async () => {
  boundary.request.mockReset().mockResolvedValueOnce({
    question: { status: "pending", questions: [{ ...questions[0], isSecret: true }] },
  });
  await expect(questionGatewayRuntime.resolveText(request)).rejects.toThrow("trusted");
  expect(boundary.request).toHaveBeenCalledOnce();
});

it("requires the hosted Gateway without a remote fallback", async () => {
  boundary.hosted = false;
  await expect(questionGatewayRuntime.resolveText(request)).rejects.toThrow("hosted Gateway");
  expect(boundary.request).not.toHaveBeenCalled();
});

it("does not answer a closed question", async () => {
  boundary.request
    .mockReset()
    .mockResolvedValueOnce({ question: { status: "answered", questions } });
  await expect(questionGatewayRuntime.resolveText(request)).resolves.toEqual({
    status: "already-terminal",
    reason: "already-terminal",
  });
  expect(boundary.request).toHaveBeenCalledOnce();
});
