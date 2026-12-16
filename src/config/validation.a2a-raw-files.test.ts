import { expect, it } from "vitest";
import { validateConfigObjectRawWithPlugins } from "./validation.js";

it.each([undefined, false, true])(
  "admits the A2A raw-file setting at cold config validation: %s",
  (allowRawFiles) => {
    const result = validateConfigObjectRawWithPlugins(
      {
        attachments: { ttlHours: 24 },
        channels: {
          a2a: {
            enabled: true,
            ...(allowRawFiles === undefined ? {} : { allowRawFiles }),
            peers: { alpha: { token: "synthetic" } },
          },
        },
      },
      { pluginMetadataSnapshot: { manifestRegistry: { plugins: [], diagnostics: [] } } },
    );
    expect(result.ok).toBe(true);
  },
);

it.each(["true", 1])(
  "rejects a nonboolean A2A raw-file setting before plugin load: %s",
  (allowRawFiles) => {
    const result = validateConfigObjectRawWithPlugins(
      { channels: { a2a: { allowRawFiles } } },
      { pluginMetadataSnapshot: { manifestRegistry: { plugins: [], diagnostics: [] } } },
    );
    expect(result.ok).toBe(false);
  },
);
