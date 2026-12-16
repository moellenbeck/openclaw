import { describe, expect, it } from "vitest";
import {
  A2aSendMessageParamsSchema,
  extractA2aMessageText,
  extractA2aMessageFiles,
  assertA2aFileRetention,
  resolveA2aRpcMethod,
} from "./protocol.js";

describe("A2A protocol message parts", () => {
  it.each([
    {},
    { text: "caption", raw: "ZmlsZQ==" },
    { raw: "not base64!" },
    { url: "file:///etc/passwd" },
    { url: "https://user:password@example.com/file" },
  ])("rejects malformed or ambiguous parts at admission: %j", (part) => {
    expect(
      A2aSendMessageParamsSchema.safeParse({
        message: { role: "ROLE_USER", parts: [part] },
      }).success,
    ).toBe(false);
  });

  it("preserves file metadata and ordered raw and URL file parts", () => {
    const parts = [
      { text: "files" },
      { raw: "ZmlsZQ==", filename: "report.txt", mediaType: "text/plain" },
      { url: "https://example.com/image.png", filename: "image.png", mediaType: "image/png" },
    ];
    expect(
      A2aSendMessageParamsSchema.parse({ message: { role: "ROLE_USER", parts } }).message.parts,
    ).toEqual(parts);
  });

  it.each([undefined, 0, -1, 0.5, 25, Number.NaN])(
    "rejects unsafe native retention: %s",
    (hours) => {
      expect(() => assertA2aFileRetention(hours)).toThrow("ttlHours");
    },
  );

  it("requires opt-in and accepts exactly the decoded per-file and aggregate limits", () => {
    const file = { raw: Buffer.alloc(128 * 1024).toString("base64"), filename: "limit.bin" };
    expect(() => extractA2aMessageFiles([file])).toThrow("allowRawFiles");
    expect(extractA2aMessageFiles([file, file], true)).toEqual([file, file]);
    expect(() => extractA2aMessageFiles([file, file, { raw: "AA==" }], true)).toThrow("256 KiB");
    expect(() =>
      extractA2aMessageFiles([{ raw: Buffer.alloc(128 * 1024 + 1).toString("base64") }], true),
    ).toThrow("128 KiB");
    expect(
      extractA2aMessageFiles(
        Array.from({ length: 8 }, () => ({ raw: "" })),
        true,
      ),
    ).toHaveLength(8);
    expect(() =>
      extractA2aMessageFiles(
        Array.from({ length: 9 }, () => ({ raw: "" })),
        true,
      ),
    ).toThrow("eight");
  });

  it.each(["Zh==", "Zm9=", "Zg", "Zg=", "Z g==", "Zg==\n", "===="])(
    "rejects noncanonical raw bytes: %j",
    (raw) => {
      expect(() => extractA2aMessageFiles([{ raw }], true)).toThrow();
    },
  );

  it("rejects URLs and preserves file positions in the native agent text", () => {
    expect(() => extractA2aMessageFiles([{ url: "https://example.com/file" }], true)).toThrow(
      "URL",
    );
    expect(
      extractA2aMessageText(
        [
          { text: "before" },
          { raw: "", filename: "a.txt" },
          { text: "between" },
          { raw: "" },
          { text: "after" },
        ],
        true,
      ),
    ).toBe('before\n[A2A attachment 1: "a.txt"]\nbetween\n[A2A attachment 2: "attachment"]\nafter');
  });

  it("extracts structured data alongside text", () => {
    expect(extractA2aMessageText([{ text: "hello" }, { data: { count: 2, ready: true } }])).toBe(
      'hello\n{"count":2,"ready":true}',
    );
  });

  it("caps extracted UTF-8 text at 64 KiB without a leading BOM or split code point", () => {
    const text = extractA2aMessageText([{ text: "\uFEFF" + "🦞".repeat(20_000) }]);

    expect(text).toBeDefined();
    expect(Buffer.byteLength(text!)).toBeLessThanOrEqual(64 * 1024);
    expect(text).toContain("[message truncated at 65536 bytes]");
    expect(text).not.toContain("�");
    expect(text).not.toContain("\uFEFF");
  });
});

describe("A2A JSON-RPC request contracts", () => {
  it("does not resolve inherited Object methods", () => {
    expect(resolveA2aRpcMethod("constructor")).toBeUndefined();
  });
});
