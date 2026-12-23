# Gateway reset and read-key proof scope

Target: unchanged published PR #178824 head `ab40f9f87bb426aadad9a548b8b57ed2aa4af781`. This directory is separate from all earlier source snapshots, images and evidence. The test-only handoff commit is not applied to the runtime source.

The initial reports use a retained image for the direct parent with the two published changes overlaid. Those reports remain local cached-build evidence. The separate public-input recipe downloads the pinned source archive and official Node image and installs dependencies afresh. Both build paths check the full regular-source manifest before and after `pnpm build`. Build and runtime use credential-free Docker isolation; runtime has no network beyond container loopback and no host mounts or published ports. See the reproduction guide for the separate cold-install qualification and its platform limits.

## Runtime sequence

The harness starts the packaged Gateway with synthetic model and HTTP peer fixtures. Authenticated A2A ingress creates ordinary native agent turns. Each turn must invoke the actual `message` tool exactly once and return the observed tool outcome.

1. Send a task and read its answer successfully.
2. Verify other-source refusals and create an independent control task.
3. Use the actual authenticated `sessions.reset` RPC. Require unchanged session ID and changed lifecycle revision.
4. Admit a new native turn and read the old task using its previous read idempotency key. Require the receipt refusal, no returned answer, and no new peer I/O.
5. Verify the session still has the reset identity. Check explicit operator reconciliation and an independent session's receipt.
6. Send and read a new task in the reset lifecycle.
7. Restart the Gateway and verify its volatile receipts are gone.

Run the complete sequence separately against v1 and correlated legacy fixtures. The legacy fixture rejects v1 methods with matching JSON-RPC IDs, then checks the 0.3 method, header and envelope.

## Key observation boundary

`replay-probe.ts` is an ordinary standalone lab plugin loaded through `plugins.load.paths`. Its documented `before_tool_call` hook supplies a stable synthetic read key. Its documented `after_tool_call` hook records the executed parameters' key, run ID, tool-call ID and session identity. It does not provide or modify session identity, lifecycle revisions, grants, capabilities or task receipts. It does not log message/tool content or credentials.

The same key must be observed before and after reset, with the same session ID and a different native run and tool-call ID. The published implementation in `message-tool-execution.ts` preserves a host-supplied retry key; `message-action-execution.ts` forwards that key to the Gateway's `message.action` request. These are source-traced semantics of the unchanged runtime, not a new test-only production hook. The observations are from supported tool hooks, not a raw capture of an internal Gateway transport frame.

## Limits

No live external peer, paid model service, Telegram service, SDK interoperability, in-flight reset race, TTL expiry, credential rotation or platform portability is claimed. The real process/Gateway path is exercised through synthetic A2A ingress. A successful result does not settle the SDK and legacy compatibility owner decisions or guarantee maintainer approval.

Do not publish `runtime/state`, full raw Gateway logs, private container inventories or generated device material. Prepare a separate bounded export of synthetic outcomes, peer counts, selected session RPC fields, tool metadata, hashes and commands only after the executions finish.
