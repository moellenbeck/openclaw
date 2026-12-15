import { A2aProtocolError } from "./protocol.js";

export function readA2aPageToken(token: string | undefined, scope: string): string | undefined {
  if (!token) {
    return undefined;
  }
  try {
    const value: unknown = JSON.parse(Buffer.from(token, "base64url").toString("utf8"));
    if (
      typeof value === "object" &&
      value !== null &&
      "scope" in value &&
      value.scope === scope &&
      "after" in value &&
      typeof value.after === "string"
    ) {
      return value.after;
    }
  } catch {}
  throw new A2aProtocolError(-32602, "Invalid page token for this request");
}

export function createA2aPageToken(scope: string, after: string): string {
  return Buffer.from(JSON.stringify({ scope, after })).toString("base64url");
}
