# Packaged Gateway reset and previous-read-key proof

Executed on 2026-12-23 against unchanged published PR #178824 head **`ab40f9f87bb426aadad9a548b8b57ed2aa4af781`**. Both protocol runs passed on their first attempt.

| Required sequence | v1 | Correlated legacy 0.3 |
| --- | --- | --- |
| Native agent sends and reads a task | Passed | Passed |
| Real authenticated `sessions.reset` preserves sessionId and changes lifecycleRevision | Passed | Passed |
| Newly admitted native turn uses the previous read key for the old task | Passed | Passed |
| Old read refused with no answer and zero additional peer requests | Passed | Passed |
| Fresh task successfully sent and read in the reset lifecycle | Passed | Passed |
| Independent-session receipt and explicit operator reconciliation | Passed | Passed |
| Gateway restart clears volatile receipt availability | Passed | Passed |
| Native turns / synthetic model requests | 10 / 20 | 10 / 20 |
| Runtime | 44.902 s | 36.968 s |

v1 totals: 3 SendMessage, 4 GetTask. Legacy totals: 3 rejected SendMessage and 4 rejected GetTask negotiation attempts, followed by 3 accepted `message/send` and 4 accepted `tasks/get`. Every negotiation rejection echoes the request ID. The fixture checks version headers and the legacy message envelope.

## Evidence

- [Cross-checked results](results.json) and [full-build/source integrity record](build.json).
- [v1 report](evidence/v1/report.json), [peer requests](evidence/v1/peer-requests.jsonl), [tool-hook observations](evidence/v1/tool-hook-observations.jsonl), [selected real session-RPC fields](evidence/v1/session-rpc-summary.json).
- [Legacy report](evidence/legacy/report.json), [peer requests](evidence/legacy/peer-requests.jsonl), [tool-hook observations](evidence/legacy/tool-hook-observations.jsonl), [selected real session-RPC fields](evidence/legacy/session-rpc-summary.json).
- [Harness](harness/run.mjs) and [standalone observation plugin](harness/replay-probe.ts).
- [Artifact hashes](artifact-sha256.json).

The report's reset entries are checked against the actual CLI/RPC output, not merely against its own success flags. The previous and post-reset keys are matched to recorded before/after hook events. Native run IDs and tool-call IDs differ; the session ID remains unchanged. Peer request timestamps are checked for zero traffic during each refused read. Raw session output hashes identify the local originals; only selected synthetic identity fields are exported.

## Observation boundary

The lab plugin uses documented `plugins.load.paths`, `before_tool_call` and `after_tool_call` hooks. It supplies only the stable synthetic read key. It neither supplies nor changes grants, session identities, lifecycle revisions or task receipts. The model emits ordinary native message calls and observes their actual results. The Gateway and authorization owners execute normally.

The key is observed in the executed tool parameters. The unchanged native implementation preserves a host-supplied key in [message-tool-execution.ts](https://github.com/openclaw/openclaw/blob/ab40f9f87bb426aadad9a548b8b57ed2aa4af781/src/agents/tools/message-tool-execution.ts#L561) and forwards it into the Gateway request in [message-action-execution.ts](https://github.com/openclaw/openclaw/blob/ab40f9f87bb426aadad9a548b8b57ed2aa4af781/src/infra/outbound/message-action-execution.ts#L208). This is supported hook observation plus source-traced forwarding, not a raw capture of an internal Gateway transport frame.

## Initial retained-cache build

Full `pnpm build` passed in 306.266 seconds, including declarations. Before/after checks matched 69,848 regular source files. Runtime image: `sha256:3a47ae7904e0e15ac4cef2e232da895ebee7fdde7865557229541e48340c66a5`.

All target execution used fresh credential-free Docker containers, Linux arm64, Node 24.22.1 and pnpm 12.15.0. No external network, host mounts or published ports; fixtures communicate on container loopback. The image was built using retained dependency/build caches from the direct parent, with the two reviewed-head files overlaid and all source hashes checked. The archive hash in the build record belongs to that parent archive. This is not a new public cold-start build or a claim that the local image is available from a registry. The separate test-only handoff patch is not applied to this runtime.

To exercise the retained image, copy the harness to `/tmp/replay-proof.mjs` and the plugin to `/tmp/replay-probe.ts` in a fresh container, then invoke the harness with `PROOF_PEER_PROTOCOL=v1` or `legacy`. It requires an absent `/home/node/a2a-reset-proof` directory and the prepared source/build at `/work`. The local outer runner creates/removes its own containers and retains failure outputs. Portability beyond this environment remains unverified.

The build and both runtime containers were removed successfully. Eight protected existing lab containers retained their identities, images, states and start times. Generated device material, full Gateway logs, runtime state and private container inventories are excluded.

The [precise scope](PROOF-SCOPE.md) excludes live external peers, Telegram services, official SDK interoperability, in-flight reset races, TTL expiry and credential rotation. These are contributor-reported local results, not hosted CI attestations or maintainer approval. SDK and legacy compatibility decisions remain separate. The source-only test correction and this evidence package are separate contributions; the runtime under test is the unchanged published PR head.

## Repeating the proof without a retained lab image

The [public-input reproduction recipe](reproduction/README.md) downloads the checksum-pinned reviewed source and the digest-pinned official Node image, installs dependencies with the frozen lockfile in a fresh container, performs the full build after disconnecting its network, and executes both protocol sequences with fresh isolated runtime state. No previous lab image, dependency cache, volume or paid service is required.

From this directory in a clean checkout:

```sh
python3 reproduction/run.py --output /tmp/openclaw-a2a-proof-$(date +%Y%m%d-%H%M%S)
```

To obtain the recipe without checking out the full OpenClaw source tree:

```sh
git clone --filter=blob:none --sparse --depth 1 --single-branch --branch contrib/a2a-gateway-proof-20261223 https://github.com/moellenbeck/openclaw.git openclaw-a2a-proof
git -C openclaw-a2a-proof sparse-checkout set lab-handoff/outbound-gateway-replay-20261223
cd openclaw-a2a-proof/lab-handoff/outbound-gateway-replay-20261223
```

The PR handoff links this report at an immutable evidence commit. The branch command is a convenience; record `git rev-parse HEAD` when repeating it. The runtime source and public base image are independently pinned in `reproduction/inputs.json`.

The qualified platform is Linux arm64 Docker on Apple Silicon. The command produces its own verification report, bounded export and cleanup records. The two initial reports above remain retained-cache results; subsequent public-input qualification evidence is recorded separately. No independent maintainer execution or hosted CI approval is implied.

## Public-input qualification on 2026-12-23

The final recipe completed from a clean, separate local Git checkout, which remained clean after execution. Its executable and fixture bytes match this published package. Source was downloaded again from the pinned public archive. The fresh package installation reported **1,469 downloaded, 0 reused**. Full build passed in **1004.159 seconds** after network disconnection, and all **69,848 regular source files** matched before and after the build.

Both real Gateway sequences passed with fresh state: [v1](qualification/evidence/v1/report.json) and [correlated legacy](qualification/evidence/legacy/report.json). Each retained the session ID across the real reset, changed the lifecycle revision, refused the old task with the prior read key and zero extra peer I/O, and successfully sent/read a fresh task. Restart, independent-session reads and explicit operator reconciliation also passed.

[Qualification summary](qualification/qualification.json), [cross-checked results](qualification/results.json), [build/source provenance](qualification/build.json), [full build output](qualification/build-logs/full-build.stdout), [build diagnostics](qualification/build-logs/full-build.stderr), and [fresh-install output](qualification/build-logs/cold-install.stdout).

The missing-fixture and existing-output failure paths were checked. A separate synthetic timer fixture verified SIGTERM propagation through the actual orchestrator step and runtime runner, with removal of its running container. The build and both Gateway containers were removed, and the eight protected existing lab containers remained unchanged. This is a contributor-run clean reproduction on the documented platform, not execution by an independent maintainer or hosted CI.
