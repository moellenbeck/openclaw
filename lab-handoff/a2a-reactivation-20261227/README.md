# A2A integration handoff — 2026-12-27

These are tested integration branches for adoption into the existing PRs. Publication in `moellenbeck/openclaw` does not change the PR branches in `acedatacloud-dev/openclaw`. We do not have push rights to that author fork. GitHub independently confirmed each integration is a fast-forward descendant of its original PR head; no force-push or history rewrite is needed.

## Candidates

| Existing PR | Integration commit | Branch | Focused tests |
| --- | --- | --- | --- |
| [194725](https://github.com/openclaw/openclaw/pull/194725) | [`11aee2a0da9d`](https://github.com/moellenbeck/openclaw/commit/11aee2a0da9dccf3429358ac4c995114267a46a6) | `codex/a2a-recovery-integration-20261227` | 181 passed |
| [196903](https://github.com/openclaw/openclaw/pull/196903) | [`b956afb2ab04`](https://github.com/moellenbeck/openclaw/commit/b956afb2ab04cfb9ad5d6892f2f8af195f9d0de8) | `codex/a2a-streaming-integration-20261227` | 225 passed |
| [196906](https://github.com/openclaw/openclaw/pull/196906) | [`b179824e5afc`](https://github.com/moellenbeck/openclaw/commit/b179824e5afcc32c7b1f1d0c23835f8fc2dae0e9) | `codex/a2a-cancellation-integration-20261227` | 189 passed |

Test counts are unique within each candidate, aggregated across successful targeted runs; repeated reruns are not counted again. Shared cases occur in more than one candidate. Each candidate passed focused TypeScript, lint/format checks, a full `pnpm build` including declarations and Control UI, and a fresh real-Gateway scenario. Commands, exit codes, wall times and raw output are under `checks/`.

Tested main is `2a4db244e616540c3ee89c7478e48a1b0bc8c9fd`. Recovery includes the previously published admission correction `ff374cfdd1d915c0a99197972b968334998d9235`. Streaming and cancellation are sibling increments over the same recovery commit, not a required chain. Their combined integration is not claimed here.

All three committed trees also merge cleanly against later main `40adfcac1f2cac595cf0b5386d9299ada0b22103`: 137 upstream paths changed since the tested base, with no changed-path overlap. This is a structural merge check; it is not an execution claim for that later main. See `candidates.json`, `mergeability-final.json`, `source-publication.json` and `checks/*/final-source.json` for exact identities and hashes.

## What the conflict resolution preserves

- Recovery uses current main's active/steered/follow-up completion owners. It reuses the current unrecoverable queued-input settlement path instead of restoring the removed interruption helper. Pending-task durability, original Task identity and message replay remain with the A2A owner.
- Authority is checked at work admission. Admitted HTTP batches, previews and cancellation retain the peer identity. Channel Stop/AbortSignal, producer cleanup, peer isolation and fresh-request authentication remain independent controls.
- Streaming retains current callback custody and group participation aggregation, source-owned queued previews, bounded backpressure, reconnect, and empty-final artifact retraction.
- Cancellation retains the current reference-counted callback custody instead of the proposal's obsolete parallel lifetime state machine. It uses exact input ownership, exclusive admission, producer/cleanup settlement and explicit `user-stop` classification; it does not cancel neighboring work.
- The current SDK guide remains in place. New callback contracts are documented at its present owner, `docs/plugins/sdk-runtime/channel.md`.

This is the simplification review for the integration: current owners and existing settlement APIs are reused, obsolete parallel helpers/state are removed, and the original proposals remain separately reviewable. The exact decisions and failed/corrected checks are documented in `INTEGRATION-NOTES.md`.

## Real Gateway proof

All scenarios start fresh synthetic state through normal Doctor, run the built Gateway, use a local scripted OpenAI-compatible endpoint, and require clean Gateway shutdown. No hosted model, real credentials or paid service is involved.

- **Recovery:** a held native request in a blocking batch completes through ordinary token rotation; normal reload is deferred until the work finishes. After reload, current credentials can read the original Task, old credentials fail, a foreign peer cannot read it, replay retains the same Task without another model call, and a new request completes. Report: `checks/recovery/gateway-proof-state/report.json`; harness: `reload-proof.mjs`.
- **Streaming:** a native preview arrives before the producer finishes; disconnecting the subscriber does not cancel the producer. SubscribeToTask reconnects, receives the terminal answer, and retained lookup/replay use the original Task with exactly one model call. Report: `checks/streaming/feature-proof-state/report.json`; harness: `feature-proof.mjs`.
- **Cancellation:** a running Task is canceled while another Task is queued in the same context. The selected model connection closes, the neighbor completes, and lookup/replay retain CANCELED without re-execution. Exactly two model calls occur, one for each Task. Report: `checks/cancellation/feature-proof-state/report.json`; harness: `feature-proof.mjs`.

The crash/graceful-restart A2A owner cases use the real SQLite restart-owner composition, including the original queued message and lifecycle settlement. The Gateway scenario above is reload proof; it is not a new end-to-end hard-crash-after-tool-effect or current-stable upgrade proof. Older proof remains scoped to its original revision.

## Reproduction and isolation

Execution platform: Linux ARM64, Node 24.22.1, pnpm 12.15.0. Public base image: `node@sha256:e8bc2eedd0e82fb45a4d9a68aff03d1fbe478fc5794a67d7dc06b72a2caaa2ec`. Dependencies were installed from pinned main with `pnpm install --frozen-lockfile`; no candidate changes dependency manifests. Build assets were prepared through the repository's existing helper. The resulting local image ID and install commands are recorded in `runtime-preparation/`.

All OpenClaw code ran in credential-free Docker. The install container had bridge networking only for public dependencies; execution containers had `network=none`, no host mounts, no published ports, user `node`, dropped capabilities and no-new-privileges. Initial limits were 2 CPUs/8 GiB; later heavy checks used up to 4 CPUs/11 GiB per container and were scheduled to fit the Docker VM. Other containers and old lab volumes were not used.

For an independent replay, use a new directory, fetch the exact candidate commits into `repo`, `streaming` and `cancellation`, and archive the tested main into `main-source.tar`. Copy `metadata.json`, `prepare-runtime.py`, `check.py` and `verify.py` into that directory. Pull the public base image above, run `prepare-runtime.py`, then `check.py --variant <name> init` and `check.py --variant <name> --source <directory> sync` (`repo` is the recovery directory). This rebuilds dependencies; it does not require the unpublished local prepared image. For the heavy checks, set only the newly created execution container to `docker update --cpus 4 --memory 11g --memory-swap 12g <created-container-id>` and run heavy jobs serially on a Docker VM with at least the recorded 15.6 GiB capacity. Re-run the recorded command arrays through `check.py --variant <name> --label <label> run -- ...`. Use the repository Vitest wrapper with `OPENCLAW_VITEST_RUNTIME=node` and one worker. Copy the appropriate Gateway harness into the container and run the command recorded in its JSON file. Always run `check.py --variant <name> cleanup` for every created execution container, including after failure. Preparation has its own cleanup path. Use a fresh proof root on every Gateway run.

These are replay helpers and an evidence packet for this integration, not a replacement for the existing portable A2A lab or a new claim that its full clean-checkout acceptance has been repeated. Do not copy the recorded `runtime-preparation/` output directory into the fresh replay workspace: preparation deliberately refuses to overwrite it.

## Limits and remaining gates

- No macOS, Windows, x64, Bun, hosted-model or external-peer interoperability claim. No new stable-upgrade, full live crash/restart, 500-request Gateway capacity run, or combined streaming+cancellation proof on these integrated candidates.
- Plugin cold-import screening passed for each built A2A entry with clean child/process-group exit. Its built-in provenance qualification is explicitly false because execution used archives without `.git`, and the build stamp has no canonical Git commit. External pinned-base/overlay hashes bind the checked source; this is functional import proof, not a qualified performance or dependency-closure measurement.
- Initial merge/fixture/type failures and the resource-stopped broad lint attempt remain in the evidence. Corrected targeted reruns passed. Focused type-aware lint is recorded separately from final TypeScript and syntax-lint checks. Build warnings from existing bundler/dependency code are retained.
- The original PR heads and their CI/review status are unchanged by this fork publication. Author/maintainer adoption, removal of any remaining stale label by the normal workflow, required CI on the actual resulting head, and SDK/storage/task-owner review remain pending. A fork branch or passing local proof does not grant merge approval.
- No new upstream PR is opened. Existing source states, old evidence, lab images and volumes are retained. Cleanup records cover only containers created for this integration.

Raw stdout, stderr and Gateway/Doctor logs are preserved byte-for-byte, including terminal whitespace. The local .gitattributes exemption applies only to those recorded log extensions; source, docs and scripts remain subject to normal whitespace checks.
