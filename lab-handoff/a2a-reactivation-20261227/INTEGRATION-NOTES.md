# A2A reactivation and integration, 2026-12-27

The three integration candidates are published for adoption. Upstream adoption and maintainer acceptance remain pending.

## Identity and authority

- Main: `2a4db244e616540c3ee89c7478e48a1b0bc8c9fd`.
- Recovery #194725: `c49e8189c7c3f37b1ffab19931a670a339180d53`.
- Streaming #196903: `1a38621ed0f051fcfff51ff2ed5e3885160c613c`.
- Cancellation #196906: `a3ebd8f73a961daad496e35e32641f9ed8ca2f16`.
- Published admission correction retained: `ff374cfdd1d915c0a99197972b968334998d9235`.
- Author fork is acedatacloud-dev/openclaw. Our account has no push rights there.
- Reactivation comments were published and read back; see metadata.json. The stale label was still visible at readback. Comments are activity, not label-removal or merge evidence.

## Integration decisions

Recovery preserves current main's active/steered/follow-up task completion ownership, proxy-aware origin resolution, and current config publication. The pending-task journal and original Task/message identity from the proposal remain. Credentials are checked at request admission; subsequent lifecycle checks use the channel AbortSignal only.

The obsolete queued-input interruption helper is not restored. The current restart owner already has an unrecoverable-input settlement path. A2A-owned sessions use that path, retaining the original queued message and failed/cancelled outcome without a generic chat redispatch. Orphan lifecycle settlement preserves the current execution-owner checks. Both crash and graceful-marker fixtures exercise this composition.

Streaming is a sibling extension over Recovery. It retains the current callback custody and group participation aggregation, adds source-owned queued previews, and preserves trusted-proxy/config test cases when extracting the HTTP fixture. Admitted SSE subscriptions no longer carry the old live credential callback. Channel Stop, socket closure, deadline and bounded backpressure remain independent lifecycle controls. Preview artifacts do not become terminal answers when the final answer is empty.

Cancellation is a sibling extension over Recovery. It uses exact source ownership and exclusive task adoption, awaits producer/cleanup settlement, and preserves current run classifications and native Stop behavior. The old four-field plugin-consumer lifetime state machine is replaced with the existing reference-counted callback custody retain/release API. A cancellation request keeps its admitted peer identity through completion; the native-effect guard only checks lifecycle. New requests use current credentials.

Both feature proposals remain separate. Neither is represented as already merged or as an accepted SDK/storage design. Upstream adoption, exact-head CI and maintainer decisions remain independent gates.

## Isolation

All repository code, dependency installation, formatting, lint, builds and tests run only in fresh credential-free Linux ARM64 Docker containers. No host mounts or published ports. Public pinned dependencies are installed with the frozen lockfile; execution containers have network=none. Other containers, retained old lab volumes, and existing source/evidence remain unchanged. Current source installs use Node 24.22.1 and pnpm 12.15.0. Test runs use the repository wrapper and supported Node fallback; no Bun proof is claimed.

Raw logs and command/exit/timing records are under checks/. The initial installed-source image is recorded under runtime-preparation/. Final source hashes, verification, source publication and cleanup are recorded in final-source.json, verification.json, source-publication.json and cleanup.json.

## Validation progress

- Recovery: 181 unique focused tests across 11 files passed; full `pnpm build` passed in 404.803 s, including declarations and Control UI. Real Gateway/normal config reload proof passed in 101.525 s using a synthetic loopback model: held batch, deferred reload, retained Task, old/new credentials, foreign peer, same-message replay, and fresh run. This is not a full live crash/restart or stable-upgrade proof.
- Streaming: 225 unique focused tests across 11 files passed. Scoped type-aware lint passed with zero warnings/errors (30 files). The initial HTTP stream tests incorrectly queried an already-cleared in-memory store after Stop; they now assert waiter settlement to FAILED and subsequent store clearance, while retaining stream-close and credential-admission checks.
- Cancellation: 189 unique focused tests across 9 files passed. Scoped type-aware lint passed with zero warnings/errors (28 files). The retained callback is asynchronous; closed-consumer tests now assert rejected promises and continue to assert that no second native cancellation occurs.
- Recovery plugin import screening passed (102.5 MiB peak RSS, clean child/process-group exit). Its built-in provenance qualification is false because the archive-based execution tree has no `.git` and no canonical build commit. Source overlay hashes and pinned base are recorded externally. This is functional import evidence, not a fully qualified performance measurement or dependency-closure attestation.
- The first broad-config lint attempt was stopped (exit 143) due resource scope, then replaced by the supported focused config with the unchanged compiler options and full transitive imports. Failures and corrected reruns are retained; none is silently treated as green.
- Later upstream main `1cebfebeb61c5997ba70d5739a6856934fd68ce7` changes 129 paths relative to the tested base, with no changed-path overlap in these three candidates. The final merge-tree check is recorded below. Tests remain explicitly pinned to `2a4db244e616540c3ee89c7478e48a1b0bc8c9fd`.

## Current-main API corrections found by type checking

The integrated fixtures now request a mutable config clone from `runtime.config.current({ clone: true })`; the restart fixture uses current `sourceRunId` markers and the required receipt terminal classification. Source cancellation explicitly supplies the current native Stop API's required `cause: "user-stop"`; the existing running/queued exact-source tests now verify that cause independently. The corrected cancellation, recovery and streaming focused TypeScript checks all pass. Recovery HTTP plus both restart-owner cases were rerun successfully (58 tests), and the cancellation source-binding/owner-settlement/HTTP rerun passed (102 tests).

Final candidate trees are recorded in candidates.json and checked byte-for-byte against the files inside their isolated execution containers in checks/*/final-source.json. All three merge cleanly against later main `1cebfebeb61c5997ba70d5739a6856934fd68ce7` using the pinned main as merge base; this is structural mergeability evidence, not execution on that later revision.

## Gateway feature proof

Streaming's fresh real Gateway proof passed in 29.679 s: native preview before producer completion, subscriber disconnect without producer cancellation, SubscribeToTask reconnect, completed retained result, and same-message replay with exactly one model invocation. Source is the streaming candidate; all inference is a loopback synthetic fixture. The harness is feature-proof.mjs and its report/logs are under checks/streaming/feature-proof-state/.

The full streaming build passed in 284.467 s. All three focused TypeScript checks passed. Recovery's final type-aware lint passed with zero warnings/errors (18 files); final syntax lint for the two feature trees also passed. Earlier feature type-aware lint remains recorded separately; final type checking includes the subsequent test/API corrections.

## Final structural merge check

All three committed integration trees also merge cleanly against later main `40adfcac1f2cac595cf0b5386d9299ada0b22103`. Its 137 changed paths relative to the tested base do not overlap these candidates. See mergeability-final.json. This does not substitute for actual-head upstream CI or maintainer review after adoption.

## Completion of local validation and publication

Cancellation's complete build passed in 298.780 s. Its fresh real Gateway scenario passed in 45.143 s: exact-source cancellation, model connection closure, queued neighbor completion in the same context, retained CANCELED lookup, and replay with exactly two model calls. All three Gateway children exited cleanly.

Recovery's full build was rerun after final fixture/API adjustments and passed in 292.582 s. The earlier Gateway run used the same production sources; its original build stamp and artifact hashes are retained with the `.gateway-proof` suffix. Streaming's final HTTP/stream rerun passed all 63 cases. Final verification and unchanged source hashes were checked before cleanup.

The three source branches were pushed atomically to moellenbeck/openclaw and read back through GitHub. GitHub compare confirms each is ahead of, with zero commits behind, its original PR head. All three execution containers were then removed; the set of other container IDs was unchanged during cleanup. No volumes were created. Old source, evidence, images and volumes remain intact. Evidence publication and handoff comments are separate from adoption into the original author fork.
