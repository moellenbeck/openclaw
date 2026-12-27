import type { OpenClawConfig } from "openclaw/plugin-sdk/config-contracts";
import { expect, it, vi } from "vitest";
import { authenticateA2aPeer } from "./peer-authorization.js";

it.each(["peer removed", "account removed", "disabled", "rotated", "stopped", "unavailable"])(
  "refuses new requests after %s",
  (change) => {
    let config: OpenClawConfig = {
      channels: { a2a: { peers: { alpha: { token: "original-token" } } } },
    };
    let available = true;
    const controller = new AbortController();
    const readConfig = () => {
      if (!available) {
        throw new Error("runtime snapshot owner unavailable");
      }
      return config;
    };
    const peerName = authenticateA2aPeer({
      authorization: "Bearer original-token",
      accountId: "default",
      readConfig,
      signal: controller.signal,
    });
    expect(peerName).toBe("alpha");
    if (change === "peer removed") {
      config = { channels: { a2a: { peers: {} } } };
    } else if (change === "account removed") {
      config = {};
    } else if (change === "disabled") {
      config.channels!.a2a!.enabled = false;
    } else if (change === "rotated") {
      config.channels!.a2a!.peers!.alpha!.token = "replacement-token";
    } else if (change === "stopped") {
      controller.abort();
    } else {
      available = false;
    }
    expect(
      authenticateA2aPeer({
        authorization: "Bearer original-token",
        accountId: "default",
        readConfig,
        signal: controller.signal,
      }),
    ).toBeUndefined();
  },
);

it("does not lend the default account credential to another account", () => {
  const readConfig = vi.fn(() => ({
    channels: { a2a: { peers: { alpha: { token: "original-token" } } } },
  }));
  expect(
    authenticateA2aPeer({
      authorization: "Bearer original-token",
      accountId: "other",
      readConfig,
      signal: new AbortController().signal,
    }),
  ).toBeUndefined();
  expect(readConfig).not.toHaveBeenCalled();
});
