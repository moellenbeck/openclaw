# A2A direct Gateway lifecycle proof — 2026-12-19

**Unmodified PR #178824 at `62678c1d413ef7ed08130bb47eeba966509eaab2` rejects a valid originating-session read before any reset. A separate four-line projection fix passes both recorded Gateway sequences.** This corroborates the [current ClawSweeper finding](https://github.com/openclaw/openclaw/pull/178824#issuecomment-6303417079), with executed behavior evidence rather than source inspection alone.

This directory is an evidence handoff, not a competing implementation PR or merge approval. The repository branch carrying these files has a historical lab base; **the runtime sources actually tested are the pinned commits below**, not that branch's root checkout. No production source in the evidence branch is changed by this handoff. The local correction is supplied as a patch for the PR author to review and apply.

## Recorded comparison

All five runs used exactly the same [harness](harness/run.mjs), the normal built Gateway, inbound A2A messages, and the actual native `message` tool. A deterministic local OpenAI-compatible fixture requests one tool action per turn and summarizes the real tool result. The remote peer is also synthetic and records every request. Neither fixture manufactures a successful tool result or bypasses Gateway authorization.

| Source | Peer protocol | Result | Sends / Gets | Duration |
|---|---|---|---|---|
| Direct parent `e5d573bb76dee3cd9129c1d62262d2e1a5f5d1f7` | v1 | Normal read succeeds; real reset preserves session ID and changes revision; old task remains readable | 2 / 2 | 49.239 s |
| Unmodified PR `62678c1d413ef7ed08130bb47eeba966509eaab2` | v1 | Send returns `readAvailable: true`; next same-session read is denied before reset | 1 / 0 | 19.597 s |
| Same unmodified PR | correlated legacy fallback | Same failed positive read | 1 / 0 | 43.408 s |
| PR + [local projection patch](diagnostic-direct-dispatch.patch) | v1 | Complete sequence passes | 3 / 4 | 45.996 s |
| PR + same local patch | correlated legacy fallback | Complete sequence passes | 3 / 4 | 45.967 s |

The legacy candidate run additionally makes one rejected v1 negotiation request. The successful legacy run makes seven such correlated negotiations: 14 total peer requests versus seven for v1. The first three runs intentionally retain exit code 1; they are not passing reset tests.

Reports and wire records:

- [Parent report](evidence/parent-v1/runtime/report.json), [wire](evidence/parent-v1/runtime/peer-requests.jsonl), [real session RPC identities](evidence/parent-v1/session-snapshots.json).
- Unmodified PR: [v1 report](evidence/candidate-v1/runtime/report.json), [v1 wire](evidence/candidate-v1/runtime/peer-requests.jsonl), [legacy report](evidence/candidate-legacy/runtime/report.json), [legacy wire](evidence/candidate-legacy/runtime/peer-requests.jsonl).
- Local correction: [v1 report](evidence/diagnostic-v1/runtime/report.json), [v1 wire](evidence/diagnostic-v1/runtime/peer-requests.jsonl), [v1 RPC identities](evidence/diagnostic-v1/session-snapshots.json); [legacy report](evidence/diagnostic-legacy/runtime/report.json), [legacy wire](evidence/diagnostic-legacy/runtime/peer-requests.jsonl), [legacy RPC identities](evidence/diagnostic-legacy/session-snapshots.json).

Each corrected run covers ten native turns plus explicit operator reconciliation: originating send/read; foreign-session and foreign-peer denial; an independent session's receipt; real `sessions.reset`; denial of the old task by a new turn; unchanged session ID and the reset revision after that turn; operator reconciliation; the independent session's continued access; a new usable post-reset receipt; and receipt loss after Gateway restart. Every rejected read causes zero peer requests. This rules out blanket denial or globally clearing all receipts as a false success.

## Cause and proposed correction

The direct Gateway path builds `actionContext` with nested `messageActionSource` but without top-level `sessionLifecycleRevision`. It then calls `dispatchChannelMessageAction` directly. The projection added in `createChannelActionContext()` covers the runner path, which this read bypasses. Consequently, `taskReceiptSource(ctx)` returns no usable source and the valid read is rejected.

The [four-line patch](diagnostic-direct-dispatch.patch) projects `trustedContext.messageActionSource?.sessionLifecycleRevision` onto that context for plugins opting into `forwardMessageActionSource`. It reuses the already admitted snapshot; it adds no request-derived authority, session-store lookup, or repeated authority decision. Only `src/gateway/server-methods/send.ts` differs from the candidate in the corrected variant.

The patch is a tested local proposal. The PR author still needs to integrate the chosen repair and a regression covering the real Gateway handler, update PR evidence, and request review. The SDK owner decision about optional hooks and correlated-only fallback remains separate.

## What this does not prove

- **The previous read idempotency key is not deliberately replayed after reset.** The harness uses new native turns/tool calls. This additional requirement in the current review remains open; these results must not be presented as complete fulfillment of that request.
- Ingress is A2A, with the native agent tool calling the configured outbound A2A peer. This is not a separate Telegram or other channel acceptance run.
- No additional claim is made for in-flight reset races, receipt TTL, token rotation, omitted legacy error IDs, official SDK interoperability, or all other PR behavior.
- These are contributor-run synthetic-fixture results. They are not maintainer approval, hosted CI, a production incident report, or approval of the unchanged PR head.

## Provenance and reproduction limits

Candidate sources came from the [fixed public archive](https://codeload.github.com/dankarization/openclaw/tar.gz/62678c1d413ef7ed08130bb47eeba966509eaab2), SHA-256 `f272cd8d0a9af3b37baa38747067789eca747daa472a6e59f02abef4fb6695e6`. The direct parent was reconstructed by reversing that commit; all 14 changed files were also checked against their [public parent-file hashes](evidence/parent-files.json). All 69,848 regular source files were checked after each build against the corresponding full manifest. The diagnostic manifest includes the one explicitly patched file.

[Source lineage](evidence/source-lineage.json) publishes selected relevant file hashes and hashes of the complete retained manifests. [Source verification results](evidence/source-verification-candidate.json), [parent verification](evidence/source-verification-parent.json), [diagnostic verification](evidence/source-verification-diagnostic.json), [image/harness identities](evidence/images.json), and [build provenance](evidence/provenance.json) distinguish the three variants. Complete large manifests, source archives, images and raw build logs remain local; their hashes are references, not downloadable artifacts in this directory.

Node `24.22.1`, pnpm `12.15.0`, Linux/aarch64 in Docker on macOS were used. Dependencies were reconciled with the pinned lockfile using `pnpm install --frozen-lockfile`. The candidate and correction passed full builds. The parent full build and default Docker build fail declaration generation with `TS2339`; its existing `build:runtime` profile succeeds without changing parent source. The first diagnostic build passed declarations but encountered Docker overlay `EXDEV` while replacing inherited generated UI output. Removing only that generated directory in the task-owned container and repeating the full build succeeded. Failed attempts were retained locally.

The builds used an existing local toolchain/dependency cache, not a cold dependency install. The Docker images are not published. This package is a reviewable trace and reusable harness, **not an independently qualified public cold-start build**, an x86 result, or a bit-reproducible image claim. See [running the harness](RUNNING.md) for the exact image contract and recorded invocation.

To validate this exported comparison and file integrity without running OpenClaw:

```sh
python3 verify-evidence.py
```

This validates recorded artifacts; it does not rerun the Gateway. The [export manifest](export-manifest.json) records exported hashes and whether each artifact was copied verbatim or reduced to selected fields. Reports and peer request records are verbatim; container records expose only isolation-relevant fields; session snapshots expose only synthetic identities and hashes of their original RPC outputs. No runtime database, generated device credentials, raw transcript, host path, or unrelated container inventory is exported.
