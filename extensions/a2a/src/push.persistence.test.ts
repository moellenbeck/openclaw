import { createPluginRuntimeMock } from "openclaw/plugin-sdk/channel-test-helpers";
import { createPluginStateKeyedStoreV2ForTests } from "openclaw/plugin-sdk/plugin-state-test-runtime";
import { withServer } from "openclaw/plugin-sdk/test-env";
import { createOpenClawTestState } from "openclaw/plugin-sdk/test-state";
import { expect, it, vi } from "vitest";
import { A2aPushNotifications, openA2aPushStore } from "./push.js";
import { A2aTaskStore, openActiveStore, openTerminalStore } from "./task-store.js";
import type { ResolvedA2aChannelAccount } from "./types.js";

it("retries failed delivery, restores unacknowledged snapshots, and retains acknowledgements in native storage", async () => {
  const state = await createOpenClawTestState({ label: "a2a-push" });
  const services: A2aPushNotifications[] = [];
  const attempts: string[] = [];
  let failures = 1;
  try {
    await withServer(
      (req, res) => {
        void (async () => {
          let body = "";
          for await (const chunk of req) body += chunk;
          const payload = JSON.parse(body);
          attempts.push(payload.task.status.state);
          res.writeHead(failures-- > 0 ? 503 : 204).end();
        })();
      },
      async (url) => {
        const runtime = createPluginRuntimeMock();
        runtime.state.openKeyedStoreV2 = (options) =>
          createPluginStateKeyedStoreV2ForTests(
            "a2a",
            { ...options, env: state.env },
            { assertCurrent() {} },
          );
        const account: ResolvedA2aChannelAccount = {
          accountId: "default",
          enabled: true,
          configured: true,
          config: { peers: { alpha: { token: "test", url } } },
          unresolvedPeers: [],
          unresolvedOutboundPeers: [],
        };
        const tasks = new A2aTaskStore(
          openTerminalStore(runtime, "default"),
          openActiveStore(runtime, "default"),
        );
        const task = await tasks.create("push", "alpha", "once");
        tasks.start(task.id);
        const durable = openA2aPushStore(runtime, "default");
        const warnings = vi.fn();
        const first = new A2aPushNotifications(durable, tasks, account, warnings);
        services.push(first);
        await first.restore();
        const config = { id: "notice", taskId: task.id, url };
        await first.create(config, "alpha");
        await vi.waitFor(
          async () => expect((await durable.entries())[0]?.value.delivered).toBeTruthy(),
          { timeout: 5000 },
        );
        expect(attempts).toEqual(["TASK_STATE_WORKING", "TASK_STATE_WORKING"]);
        await first.stop();
        const resumed = new A2aPushNotifications(
          openA2aPushStore(runtime, "default"),
          tasks,
          account,
          warnings,
        );
        services.push(resumed);
        await resumed.restore();
        expect(resumed.get(task.id, "notice", "alpha")).toEqual(config);
        expect(() => resumed.get(task.id, "notice", "beta")).toThrow("Task not found");
        await new Promise((resolve) => setTimeout(resolve, 100));
        expect(attempts).toHaveLength(2);
        failures = 100;
        await tasks.complete(task.id, "done");
        await vi.waitFor(() => expect(attempts).toHaveLength(3));
        await resumed.stop();
        failures = 0;
        const restoredTasks = new A2aTaskStore(
          openTerminalStore(runtime, "default"),
          openActiveStore(runtime, "default"),
        );
        await restoredTasks.restore();
        const recovered = new A2aPushNotifications(
          openA2aPushStore(runtime, "default"),
          restoredTasks,
          account,
          warnings,
        );
        services.push(recovered);
        await recovered.restore();
        await vi.waitFor(() => expect(attempts).toHaveLength(4));
        expect(attempts.at(-1)).toBe("TASK_STATE_COMPLETED");
        await recovered.delete(task.id, "notice", "alpha");
        expect(await durable.entries()).toEqual([]);
        expect(warnings).not.toHaveBeenCalled();
      },
    );
  } finally {
    await Promise.all(services.map((service) => service.stop()));
    await state.cleanup();
  }
});
