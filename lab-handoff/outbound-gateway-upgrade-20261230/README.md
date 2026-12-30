# PR #178824: exact-head Gateway and stable-upgrade evidence

Runtime target: `c31ca408eb8efb5fbe8ea36251352e2ea721dd55`, unchanged public PR source. This package supplements the earlier `ab40f9f87bb4` Gateway proof. It makes no claim about later commits.

## Results — 2026-12-30

All four scenarios passed on their first run. Full `pnpm build`, including declarations and Control UI, passed in **288.091 seconds**. All **71,038** regular source files matched the pinned archive before and after the build. Node **24.22.1**, pnpm **12.15.0**, Linux arm64.

| Scenario | Result | Native turns | Runtime |
| --- | --- | ---: | ---: |
| v1 | Passed | 10 | 36.721 s |
| legacy | Passed | 10 | 34.362 s |
| legacy-no-id | Passed | 10 | 36.337 s |
| upgrade | Passed | 12 | 74.551 s |

In total: **42 native agent turns, 84 synthetic model requests**. All receipt refusals generated zero extra peer I/O. The upgrade preserved all four existing conversation messages exactly, the session ID and the A2A peer configuration; Doctor was applied twice. Stable and candidate send parameters matched after removing only the generated message ID.

- [Independent cross-check](results.json), [build and package provenance](build.json), [artifact hashes](artifact-sha256.json).
- [Modern peer](evidence/v1/report.json), [legacy peer](evidence/legacy/report.json), [legacy errors without IDs](evidence/legacy-no-id/report.json), [upgrade](evidence/upgrade/report.json).
- Each evidence directory contains request traces, tool-hook observations, selected session-RPC fields and isolation records; [upgrade continuity](evidence/upgrade/upgrade-rpc-summary.json).
- [Full build output](build-logs/full-build.stdout), [diagnostics](build-logs/full-build.stderr), [fresh installation](build-logs/cold-install.stdout).

The build container and four runtime containers were removed successfully. No pre-existing container was running or present at the initial inventory; the final Docker container inventory is also empty. The locally built image is retained. No PR source change was needed.

## Scenarios

The harness boots the built Gateway with authenticated A2A ingress and the native agent `message` tool. Only the model and remote peer are synthetic HTTP fixtures, on container loopback. The Gateway, native tool dispatch, receipt handling, session store, reset RPC and restart are real.

Each candidate sequence exercises originating send/read, foreign-session and foreign-peer refusals, an independent control session, actual `sessions.reset`, reusing the previous read key in a new native turn, fresh send/read after reset, direct-operator reconciliation, and receipt refusal after Gateway restart. Refused reads must generate zero additional peer requests.

Three peer modes use the same flow:

- `v1`: accepts `SendMessage` and `GetTask`.
- `legacy`: rejects these methods with a correlated JSON-RPC method-not-found error, accepts `message/send` and `tasks/get`.
- `legacy-no-id`: same older-method peer, but negotiation errors omit the JSON-RPC ID. Successful replies remain correlated.

The legacy fixture accepts OpenClaw's existing send envelope, with `ROLE_USER`, `returnImmediately: true`, and no version header. This tests the older-method compatibility contract retained by this PR; it is **not** a strict A2A 0.3 interoperability claim. No Agent Card discovery or protocol selection is expected. The peer validates the request fields, and the upgrade verification compares stable and candidate send parameters excluding only the generated message ID.

## Upgrade boundary

The upgrade scenario runs the published npm package `openclaw@2026.12.21` first, against the same `legacy-no-id` peer. A real native send creates a persisted session and conversation. After a graceful stop the harness backs up the fresh synthetic state, switches the runtime to the candidate build, runs candidate Doctor twice, then starts the candidate Gateway with that same state.

It checks that the A2A configuration, session ID and conversation history survive. The old task has no candidate receipt and must be refused without peer I/O. A new task must send/read successfully, followed by the full reset/recovery/restart sequence. The peer remains running throughout the transition.

This is a runtime replacement plus Doctor/state-continuity test. It does not test the updater's download, deployment, rollback, service-manager or self-update paths. The specified baseline is v2026.12.21, not a claim that this is today's latest release.

## Observation and limits

The standalone lab plugin uses supported before/after-tool hooks to supply and observe a stable synthetic read idempotency key. It does not supply or alter grants, session identity, lifecycle revisions or receipts. Reuse is observed in native tool parameters, with the forwarding path inspected in the exact-head source; this is not a raw capture of internal Gateway frames.

No production data, real service credentials, external peers, paid models, official SDK interoperability, TTL timing, in-flight reset race, or credential rotation is covered. SDK-owner approval for the optional adapter hooks remains a separate decision. Contributor-local evidence is not hosted CI or maintainer approval.

All OpenClaw execution is in credential-free Linux arm64 Docker. The official Node image and source commit/archive are pinned. The candidate uses a fresh frozen-lockfile dependency install; the stable npm artifact is integrity-checked and its resolved dependency lock is included as `stable-package-lock.json`. Network is available only for dependency/build-asset preparation; build and runtime have no external network. Runtime containers have no host mounts, volumes or published ports and use an unprivileged user with dropped capabilities.

Only bounded synthetic reports, peer requests, hook metadata, selected session-RPC fields, provenance and checksums are published. Raw Gateway logs, state databases, generated device keys, full conversation history and private Docker inventories are excluded.

## Repeat

From this package directory, with Python 3 and a Linux arm64 Docker engine:

```sh
python3 reproduce.py --output /tmp/openclaw-a2a-proof-20261230-repeat
```

The output path must not exist. The command copies the recipe into its own workspace, downloads checksum-pinned public inputs, builds its own image, runs all four scenarios with fresh state, and produces `work/handoff/results.json`. Existing lab images, volumes or credentials are not required. Build and runtime helpers remove only their own containers on completion/failure; SIGTERM is forwarded to their cleanup paths. Retained raw runtime output stays local and must not be published wholesale.

The recorded run invoked these build/runtime/verification components individually; the convenience wrapper was added afterward and is not claimed as a separately qualified clean-checkout run. The candidate install uses its frozen pnpm lockfile. The stable artifact is pinned by npm integrity; its first installation resolved transitive dependencies on the execution date. The exact resulting npm lock is supplied for comparison, but this recipe's baseline `npm install` can resolve a different transitive tree later. Cross-platform or bit-for-bit reproducibility is not claimed.
