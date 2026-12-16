import { truncateUtf8Prefix } from "openclaw/plugin-sdk/text-utility-runtime";
import { z } from "zod";

const A2A_CONTEXT_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
const A2A_MESSAGE_MAX_BYTES = 64 * 1024;
export const A2A_FILE_MAX_BYTES = 128 * 1024;
export const A2A_FILES_MAX_BYTES = 256 * 1024;
export const A2A_FILES_MAX_COUNT = 8;
const A2A_TRUNCATION_MARKER = `\n[message truncated at ${A2A_MESSAGE_MAX_BYTES} bytes]`;

type A2aPartMetadata = {
  metadata?: Record<string, unknown>;
  filename?: string;
  mediaType?: string;
};

export type A2aFilePart = A2aPartMetadata & ({ url: string } | { raw: string });

export type A2aMessagePart = A2aPartMetadata &
  ({ text: string } | { data: unknown } | { url: string } | { raw: string });

export type A2aMessageRecord = {
  messageId: string;
  contextId?: string;
  taskId?: string;
  role: "ROLE_USER" | "ROLE_AGENT";
  parts: A2aMessagePart[];
  metadata?: Record<string, unknown>;
};

export type A2aTaskRecord = {
  id: string;
  contextId: string;
  status:
    | { state: "TASK_STATE_SUBMITTED" | "TASK_STATE_WORKING"; timestamp: string }
    | {
        state:
          | "TASK_STATE_COMPLETED"
          | "TASK_STATE_FAILED"
          | "TASK_STATE_CANCELED"
          | "TASK_STATE_REJECTED"
          | "TASK_STATE_INPUT_REQUIRED"
          | "TASK_STATE_AUTH_REQUIRED";
        timestamp: string;
        message?: A2aMessageRecord;
      };
  artifacts: {
    artifactId: string;
    name?: string;
    parts: A2aMessagePart[];
  }[];
  history: A2aMessageRecord[];
};

export const A2aRpcRequestSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.number().finite(), z.null()]).optional(),
  method: z.string().min(1),
  params: z.unknown().optional(),
});

const A2aMetadataSchema = z.record(z.string(), z.unknown());
const A2aInboundPartSchema = z
  .object({
    text: z.string().optional(),
    data: z.unknown().optional(),
    raw: z
      .string()
      .regex(/^[A-Za-z0-9+/]*={0,2}$/)
      .optional(),
    url: z
      .url()
      .refine((value) => {
        const url = new URL(value);
        return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password;
      })
      .optional(),
    filename: z.string().max(255).optional(),
    mediaType: z.string().max(255).optional(),
    metadata: A2aMetadataSchema.optional(),
  })
  .refine(
    (part) =>
      [part.text, part.data, part.raw, part.url].filter((value) => value !== undefined).length ===
      1,
  );

export function assertA2aFileRetention(ttlHours: number | undefined): void {
  if (ttlHours === undefined || !Number.isInteger(ttlHours) || ttlHours < 1 || ttlHours > 24) {
    throw new A2aProtocolError(
      -32602,
      "Incoming raw files require attachments.ttlHours an integer from 1 to 24",
    );
  }
}

export function extractA2aMessageFiles(parts: unknown[], allowRawFiles = false): A2aFilePart[] {
  const files: A2aFilePart[] = [];
  let total = 0;
  for (const candidate of parts) {
    const parsed = A2aInboundPartSchema.safeParse(candidate);
    if (!parsed.success) {
      throw new A2aProtocolError(-32602, "Invalid A2A message part");
    }
    const { raw, url, filename, mediaType, metadata } = parsed.data;
    if (raw === undefined && url === undefined) {
      continue;
    }
    if (!allowRawFiles) {
      throw new A2aProtocolError(-32602, "File parts require channels.a2a.allowRawFiles: true");
    }
    if (url !== undefined || raw === undefined) {
      throw new A2aProtocolError(-32602, "URL file parts are not supported; use bounded raw files");
    }
    const padding = raw.endsWith("==") ? 2 : raw.endsWith("=") ? 1 : 0;
    const bytes = (raw.length / 4) * 3 - padding;
    if (raw.length % 4 !== 0 || bytes < 0 || bytes > A2A_FILE_MAX_BYTES) {
      throw new A2aProtocolError(-32602, "A raw file must be valid base64 and at most 128 KiB");
    }
    if (Buffer.from(raw, "base64").toString("base64") !== raw) {
      throw new A2aProtocolError(-32602, "A raw file must use canonical base64");
    }
    total += bytes;
    if (total > A2A_FILES_MAX_BYTES || files.length >= A2A_FILES_MAX_COUNT) {
      throw new A2aProtocolError(
        -32602,
        "A message can contain at most eight files and 256 KiB of decoded file bytes",
      );
    }
    files.push({
      raw,
      ...(filename !== undefined ? { filename } : {}),
      ...(mediaType !== undefined ? { mediaType } : {}),
      ...(metadata !== undefined ? { metadata } : {}),
    });
  }
  return files;
}

const A2aHeaderValueSchema = z
  .string()
  .max(4096)
  .regex(/^[\x20-\x7e]*$/);

export const A2aPushConfigSchema = z.object({
  id: z.string().min(1).max(128).optional(),
  taskId: z.string().min(1).optional(),
  url: z
    .url()
    .max(4096)
    .refine((value) => {
      const url = new URL(value);
      return (
        ["http:", "https:"].includes(url.protocol) && !url.username && !url.password && !url.hash
      );
    }),
  token: A2aHeaderValueSchema.optional(),
  authentication: z
    .object({
      scheme: z.enum(["Bearer", "Basic"]),
      credentials: A2aHeaderValueSchema.min(1),
    })
    .optional(),
  tenant: z.string().optional(),
});

export type A2aPushConfig = z.infer<typeof A2aPushConfigSchema> & { id: string; taskId: string };

export const A2aPushRequestSchema = z.object({
  taskId: z.string().min(1),
  id: z.string().min(1).optional(),
  pageSize: z.number().int().min(1).max(100).default(50),
  pageToken: z.string().max(2048).optional(),
  tenant: z.string().optional(),
});

export const A2aSendMessageParamsSchema = z.object({
  message: z.object({
    messageId: z.string().min(1).optional(),
    contextId: z.string().regex(A2A_CONTEXT_PATTERN).optional(),
    taskId: z.string().min(1).optional(),
    role: z.enum(["ROLE_USER", "ROLE_AGENT", "user", "agent"]),
    parts: z.array(A2aInboundPartSchema).min(1),
    metadata: A2aMetadataSchema.optional(),
  }),
  configuration: z
    .object({
      acceptedOutputModes: z.array(z.string()).optional(),
      historyLength: z.number().int().nonnegative().optional(),
      returnImmediately: z.boolean().optional(),
      taskPushNotificationConfig: A2aPushConfigSchema.optional(),
    })
    .optional(),
  tenant: z.string().optional(),
  metadata: A2aMetadataSchema.optional(),
});

export const A2aTaskRequestParamsSchema = z.object({
  id: z.string().min(1),
  historyLength: z.number().int().nonnegative().optional(),
  tenant: z.string().optional(),
});

export const A2aListTasksParamsSchema = z.object({
  contextId: z.string().max(128).optional(),
  status: z
    .enum([
      "TASK_STATE_UNSPECIFIED",
      "TASK_STATE_SUBMITTED",
      "TASK_STATE_WORKING",
      "TASK_STATE_COMPLETED",
      "TASK_STATE_FAILED",
      "TASK_STATE_CANCELED",
      "TASK_STATE_REJECTED",
      "TASK_STATE_INPUT_REQUIRED",
      "TASK_STATE_AUTH_REQUIRED",
    ])
    .optional(),
  pageSize: z.number().int().min(1).max(100).default(50),
  pageToken: z.string().max(2048).optional(),
  historyLength: z.number().int().nonnegative().optional(),
  statusTimestampAfter: z.iso.datetime({ offset: true }).optional(),
  includeArtifacts: z.boolean().default(false),
  tenant: z.string().optional(),
});

export type A2aListTasksParams = z.infer<typeof A2aListTasksParamsSchema>;

type A2aCanonicalMethod =
  | "SendMessage"
  | "GetTask"
  | "ListTasks"
  | "SendStreamingMessage"
  | "SubscribeToTask"
  | "CreateTaskPushNotificationConfig"
  | "GetTaskPushNotificationConfig"
  | "ListTaskPushNotificationConfigs"
  | "DeleteTaskPushNotificationConfig"
  | "CancelTask";

const A2A_METHOD_ALIASES: Readonly<Record<string, A2aCanonicalMethod>> = {
  SendMessage: "SendMessage",
  SendStreamingMessage: "SendStreamingMessage",
  SubscribeToTask: "SubscribeToTask",
  GetTask: "GetTask",
  ListTasks: "ListTasks",
  CancelTask: "CancelTask",
  CreateTaskPushNotificationConfig: "CreateTaskPushNotificationConfig",
  GetTaskPushNotificationConfig: "GetTaskPushNotificationConfig",
  ListTaskPushNotificationConfigs: "ListTaskPushNotificationConfigs",
  DeleteTaskPushNotificationConfig: "DeleteTaskPushNotificationConfig",
  "tasks/cancel": "CancelTask",
  "message/send": "SendMessage",
  "tasks/get": "GetTask",
};

const A2A_UNSUPPORTED_METHODS = new Set(["GetExtendedAgentCard"]);

export function resolveA2aRpcMethod(
  method: string,
): A2aCanonicalMethod | "unsupported" | undefined {
  if (Object.hasOwn(A2A_METHOD_ALIASES, method)) {
    return A2A_METHOD_ALIASES[method];
  }
  return A2A_UNSUPPORTED_METHODS.has(method) ? "unsupported" : undefined;
}

export function extractA2aMessageText(
  parts: unknown[],
  includeFileMarkers = false,
): string | undefined {
  const textParts: string[] = [];
  let fileIndex = 0;
  for (const candidate of parts) {
    const parsed = A2aInboundPartSchema.safeParse(candidate);
    if (!parsed.success) {
      continue;
    }
    if (parsed.data.text !== undefined) {
      textParts.push(parsed.data.text);
    } else if (Object.hasOwn(parsed.data, "data") && parsed.data.data !== undefined) {
      textParts.push(JSON.stringify(parsed.data.data));
    } else if (includeFileMarkers && parsed.data.raw !== undefined) {
      fileIndex += 1;
      textParts.push(
        `[A2A attachment ${fileIndex}: ${JSON.stringify(parsed.data.filename ?? "attachment")}]`,
      );
    }
  }

  const text = textParts.join("\n");
  if (!text.trim()) {
    return undefined;
  }
  if (Buffer.byteLength(text) <= A2A_MESSAGE_MAX_BYTES) {
    return text;
  }

  const prefixBytes = A2A_MESSAGE_MAX_BYTES - Buffer.byteLength(A2A_TRUNCATION_MARKER);
  return truncateUtf8Prefix(text, prefixBytes).replace(/^\uFEFF/, "") + A2A_TRUNCATION_MARKER;
}

export class A2aProtocolError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
    this.name = "A2aProtocolError";
  }
}
