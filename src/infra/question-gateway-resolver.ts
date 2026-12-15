import type {
  QuestionAnswers,
  QuestionGetResult,
  QuestionResolveResult,
} from "../../packages/gateway-protocol/src/schema/questions.js";
import type { ChannelQuestionCaller } from "../agents/harness/gateway-question.js";
import {
  bindAgentToolGatewayRequest,
  getInProcessGatewayToolContext,
} from "../agents/tools/in-process-gateway.js";
import type { OpenClawConfig } from "../config/types.openclaw.js";
import { callGateway } from "../gateway/call.js";

const QUESTION_RECORD_ID_PATTERN = /^ask_[a-f0-9]{32}$/u;

export type ResolveQuestionOverGatewayResult =
  | { status: "answered"; questionId: string; optionValue: string }
  | { status: "custom-input"; questionId: string }
  | { status: "already-terminal"; reason: "already-terminal" | "not-found" };

export type QuestionResolutionAuthorizer = () => boolean | Promise<boolean>;

export type ResolveQuestionOverGatewayDenial = { status: "denied" };

type QuestionResolutionBase = {
  cfg: OpenClawConfig;
  questionId: string;
  clientDisplayName?: string;
};

type QuestionResolutionChoice =
  | {
      optionValue: string;
      optionIndex?: never;
      customInput?: never;
    }
  | {
      optionIndex: number;
      optionValue?: never;
      customInput?: never;
    }
  | {
      customInput: true;
      optionIndex?: never;
      optionValue?: never;
    };

export type ResolveQuestionOverGatewayParams = QuestionResolutionBase &
  QuestionResolutionChoice & {
    senderId?: string | null;
    gatewayUrl?: string;
    version?: never;
    caller?: never;
  };

export type ResolveQuestionOverGatewayParamsV2 = QuestionResolutionBase &
  QuestionResolutionChoice & {
    version: 2;
    caller: ChannelQuestionCaller;
    authorize?: QuestionResolutionAuthorizer;
    senderId?: never;
    gatewayUrl?: never;
  };

export type ResolveQuestionTextOverGatewayParamsV2 = QuestionResolutionBase & {
  version: 2;
  caller: ChannelQuestionCaller;
  inputText: string;
  authorize?: QuestionResolutionAuthorizer;
  senderId?: never;
  gatewayUrl?: never;
  optionValue?: never;
  optionIndex?: never;
  customInput?: never;
};

export type ResolveQuestionTextOverGatewayResult =
  | { status: "answered"; questionId: string }
  | Extract<ResolveQuestionOverGatewayResult, { status: "already-terminal" }>
  | ResolveQuestionOverGatewayDenial;

export function resolveQuestionTextOverGateway(
  params: ResolveQuestionTextOverGatewayParamsV2,
): Promise<ResolveQuestionTextOverGatewayResult> {
  return resolveQuestionOverGateway(params);
}

function terminalResolution(
  error: unknown,
): Extract<ResolveQuestionOverGatewayResult, { status: "already-terminal" }> {
  if (!(error instanceof Error) || error.name !== "GatewayClientRequestError") {
    throw error;
  }
  const details = (error as Error & { details?: unknown }).details;
  if (!details || typeof details !== "object" || Array.isArray(details)) {
    throw error;
  }
  const reason = (details as { reason?: unknown }).reason;
  if (reason === "QUESTION_ALREADY_TERMINAL") {
    return { status: "already-terminal", reason: "already-terminal" };
  }
  if (reason === "QUESTION_NOT_FOUND") {
    return { status: "already-terminal", reason: "not-found" };
  }
  throw error;
}

export type AuthorizedResolveQuestionOverGatewayParams = ResolveQuestionOverGatewayParams & {
  authorize: QuestionResolutionAuthorizer;
};

export async function resolveQuestionOverGateway(
  params: ResolveQuestionTextOverGatewayParamsV2,
): Promise<ResolveQuestionTextOverGatewayResult>;
export async function resolveQuestionOverGateway(
  params: ResolveQuestionOverGatewayParamsV2,
): Promise<ResolveQuestionOverGatewayResult | ResolveQuestionOverGatewayDenial>;
export async function resolveQuestionOverGateway(
  params: AuthorizedResolveQuestionOverGatewayParams,
): Promise<ResolveQuestionOverGatewayResult | ResolveQuestionOverGatewayDenial>;
export async function resolveQuestionOverGateway(
  params: ResolveQuestionOverGatewayParams,
): Promise<ResolveQuestionOverGatewayResult>;
export async function resolveQuestionOverGateway(
  params:
    | (ResolveQuestionOverGatewayParams & { authorize?: QuestionResolutionAuthorizer })
    | ResolveQuestionOverGatewayParamsV2
    | ResolveQuestionTextOverGatewayParamsV2,
): Promise<ResolveQuestionOverGatewayResult | ResolveQuestionTextOverGatewayResult> {
  if (!QUESTION_RECORD_ID_PATTERN.test(params.questionId)) {
    throw new Error("question resolution requires a valid question record id");
  }
  const inputText = "inputText" in params ? params.inputText : undefined;
  if (inputText !== undefined && params.version !== 2) {
    throw new Error("text question resolution requires a native channel caller");
  }
  if (inputText !== undefined && !inputText.trim()) {
    throw new Error("question resolution requires non-empty input text");
  }
  if (
    inputText === undefined &&
    params.customInput !== true &&
    params.optionValue === undefined &&
    !Number.isInteger(params.optionIndex)
  ) {
    throw new Error("question resolution requires an option value or index");
  }
  if (params.optionValue !== undefined && !params.optionValue) {
    throw new Error("question resolution requires a non-empty option value");
  }
  if (params.version === 2) {
    const context = getInProcessGatewayToolContext();
    if (params.gatewayUrl || !context || context.localEmbedded) {
      throw new Error("native question resolution requires the hosted Gateway");
    }
  }
  const senderId = params.version === 2 ? params.caller.senderId : params.senderId;
  const gatewayOptions = {
    config: params.cfg,
    url: params.gatewayUrl,
    scopes: ["operator.questions" as const],
    clientDisplayName: params.clientDisplayName ?? `Question (${senderId?.trim() || "unknown"})`,
  };
  const request = params.gatewayUrl?.trim()
    ? callGateway
    : bindAgentToolGatewayRequest({ hostedOnly: true });
  let getResult: QuestionGetResult;
  try {
    getResult = await request<QuestionGetResult>({
      ...gatewayOptions,
      method: "question.get",
      params: { id: params.questionId },
    });
  } catch (error) {
    return terminalResolution(error);
  }

  const record = getResult.question;
  if (record.status !== "pending") {
    return { status: "already-terminal", reason: "already-terminal" };
  }
  const question = record.questions.length === 1 ? record.questions[0] : undefined;
  if (inputText !== undefined && record.questions.some((entry) => entry.isSecret)) {
    throw new Error("Secret questions require a trusted OpenClaw credential dialog");
  }
  if (inputText === undefined && (!question || question.multiSelect || question.isSecret)) {
    throw new Error("question button resolution requires one tappable question");
  }
  if (params.version === 2) {
    const { authorizePendingAgentQuestionChannelAnswer } =
      await import("../agents/harness/gateway-question.js");
    if (
      !(await authorizePendingAgentQuestionChannelAnswer({
        cfg: params.cfg,
        questionId: params.questionId,
        sessionKey: record.sessionKey,
        caller: params.caller,
      }))
    ) {
      return { status: "denied" };
    }
  }
  const resolveAnswers = async (answers: QuestionAnswers) => {
    if (params.authorize && !(await params.authorize())) {
      return { status: "denied" as const };
    }
    try {
      await request<QuestionResolveResult>({
        ...gatewayOptions,
        method: "question.resolve",
        params: {
          id: params.questionId,
          answers,
          resolvedBy: senderId?.trim() || undefined,
        },
      });
    } catch (error) {
      return terminalResolution(error);
    }
    return undefined;
  };
  if (inputText !== undefined) {
    const { buildAgentHarnessUserInputAnswers } =
      await import("../agents/harness/user-input-bridge.js");
    const parsed = buildAgentHarnessUserInputAnswers(
      record.questions.map(({ questionId: id, ...entry }) => Object.assign(entry, { id })),
      inputText,
    );
    const failure = await resolveAnswers({
      answers: Object.fromEntries(
        Object.entries(parsed.answers).map(([id, answer]) => [id, answer.answers]),
      ),
    });
    return failure ?? { status: "answered", questionId: params.questionId };
  }
  if (!question) {
    throw new Error("question button resolution requires one tappable question");
  }
  if (params.customInput === true) {
    if (!question.isOther) {
      throw new Error("question does not allow a custom answer");
    }
    return { status: "custom-input", questionId: question.questionId };
  }
  const option = question.options[params.optionIndex as number];
  const optionValue = params.optionValue ?? option?.value ?? option?.label;
  if (!optionValue) {
    throw new Error("question resolution index does not match a declared option");
  }
  const failure = await resolveAnswers({ answers: { [question.questionId]: [optionValue] } });
  if (failure) {
    return failure;
  }
  return { status: "answered", questionId: question.questionId, optionValue };
}
