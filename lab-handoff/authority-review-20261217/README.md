# A2A request admission: proposed fix and evidence

This handoff implements [review 6389431143 on OpenClaw PR #194725](https://github.com/openclaw/openclaw/pull/194725#pullrequestreview-6389431143): check peer authority when accepting new work, and retain that admitted identity while the work runs.

- Proposed code commit: [`ff374cfdd1d915c0a99197972b968334998d9235`](https://github.com/moellenbeck/openclaw/commit/ff374cfdd1d915c0a99197972b968334998d9235).
- Exact parent / reviewed Recovery head: `c49e8189c7c3f37b1ffab19931a670a339180d53`.
- [Eight-file code delta](https://github.com/moellenbeck/openclaw/compare/c49e8189c7c3f37b1ffab19931a670a339180d53...ff374cfdd1d915c0a99197972b968334998d9235), also provided as [fix.patch](fix.patch).
- [Coordination and follow-up status](https://github.com/openclaw/openclaw/issues/223738).

The code is offered for adoption by the original PR author. Publishing this handoff does not change the head of #194725 or imply maintainer approval, green upstream CI, or a merge. The evidence branch adds only this handoff directory on top of the code commit; use the code commit for adoption.

## Behavior

The early unauthenticated-upload filter remains. Definitive authentication happens after reading the request body and before starting RPC work. Only the authenticated peer name crosses that boundary. Token rotation no longer rejects work after durable admission, inside the detached run, during inbound preparation, or after a blocking response/batch has completed.

Channel lifetime remains independent: the AbortSignal is checked at inbound entry and after ingress/envelope preparation and is passed into native dispatch as a lifecycle guard. Fresh requests still authenticate against current configuration. Peer isolation, native run admission/Stop ownership, task storage, terminal persistence, recovery, and original-ID replay retain their existing owners and contracts. There are no SDK, schema, retention, or feature API changes. The three production files shrink by 58 lines; 31 net additional test lines have an explicit allocation.

## Executed validation — 2026-12-17

| Check | Result | Evidence |
| --- | --- | --- |
| Final A2A suite | 132 passed, zero failed/skipped, 11 files | [Native aggregate](evidence/tests-final.json), [process index](evidence/tests-final.reports/index.json), [log](evidence/tests-final.log) |
| Before-fix boundary probes | Three desired HTTP cases and two desired inbound cases fail on the original code | [HTTP](before/desired-http.json), [inbound](before/desired-inbound.json), [expectation patch](before/expectation-probes.patch) |
| Production and changed-test types | Passed, including the official A2A package project after normal SDK declaration preparation | [Package boundary](evidence/typecheck-production-boundary-final.log), [source](evidence/typecheck-production-final.log), [tests](evidence/typecheck-tests-final.log) |
| Scoped lint / format | Passed | [Production lint](evidence/lint-production.log), [test lint](evidence/lint-tests-final.log), [format](evidence/format-check-final.log) |
| Full build | Original and candidate passed | [Original log](evidence/build-baseline.log), [candidate log](evidence/build-candidate.log), [build identity](evidence/candidate-build-info.json) |
| Real Gateway / ordinary config reload | Both original and candidate passed in separate fresh state | [Original report](evidence/gateway-baseline-report.json), [candidate report](evidence/gateway-candidate-report.json), [candidate runtime log](evidence/gateway-candidate-runtime.log) |
| Built A2A entry import | Qualified source/build association, successful import, peak RSS 103.48 MiB | [Native report](evidence/a2a-entrypoint-memory-final.json) |
| Independent local code review | No blocking correctness findings; not a maintainer approval | [Review notes](REVIEW.md) |

The native test aggregate counts nested suites separately; the 11-file count is `testResults.length`. The earlier probes are focused diagnostic runs with intentionally skipped unrelated tests, not the final suite. Their changed expectations were deliberately run against the original implementation. The complete candidate includes both HTTP and inbound fixes; changing only the HTTP sites was insufficient in the earlier audit.

### What the real Gateway run proves

The harness starts the built Gateway through its normal CLI and Doctor, with a synthetic OpenAI-compatible completion server on container loopback. It completes a seed task, holds a native model response in a blocking A2A batch, atomically rotates the normal watched config, observes the real reload decision, then releases the response. It checks both completed batch results, actual channel restart, retained task retrieval, old token rejection (401), new token acceptance, foreign-peer rejection (-32001), replay without another model call, and a fresh post-reload task. Exactly three synthetic model calls occur; the Gateway exits normally with code 0.

**The original Gateway also passes:** normal reload defers config publication until active work finishes. This is lifecycle integration evidence, not a red/green reproduction of the token callback defect. The deterministic HTTP/inbound probes provide the failing-before evidence. The harness neither disables shutdown nor forces private config publication.

## Provenance and inspection

[provenance.json](provenance.json) records the exact source, patch hash, file hashes, local image identity, and toolchain. [runtime-provenance.json](evidence/runtime-provenance.json) records container isolation and the hash of the executed harness. [manifest.json](manifest.json) hashes every published file except itself and maps copied evidence to its original path and hash. Original evidence bytes are preserved; filenames are remapped only where indicated.

Execution was exclusively in credential-free Linux ARM64 Docker containers, Node 24.22.1 and pnpm 12.15.0. No host credential mounts, published ports, or paid provider calls were used. Public native-asset preparation used networking; builds and Gateway runs ran after disconnection. Tests and the fresh candidate container used `--network none`. Only the task's three temporary containers were removed afterwards. Existing lab containers, source worktrees, and earlier evidence were preserved.

## Reviewing and reproducing

Fetch the proposed commit for review or adoption:

```sh
git fetch https://github.com/moellenbeck/openclaw.git contrib/a2a-request-admission-20261217
git show --stat ff374cfdd1d915c0a99197972b968334998d9235
# On a suitable contribution branch based on the stated parent:
git cherry-pick ff374cfdd1d915c0a99197972b968334998d9235
```

Run all repository code only in an isolated Docker environment. [Commands and reproduction limits](REPRODUCE.md) list the commands actually executed. [gateway-proof/run.mjs.txt](gateway-proof/run.mjs.txt) contains the exact executed harness source; copy it to a `.mjs` filename inside the container. [Harness contract](gateway-proof/README.md) explains fresh state, assertions, logs, and cleanup ownership. Copy the two scoped type configurations into `/work/.artifacts/authority-proof/` if replaying their commands.

This evidence bundle is **not a newly qualified public cold-start runner**. The preserved Docker image is local, not published, and its digest is provenance rather than a pullable distribution. Rebuilding requires frozen dependencies and the pinned platform-specific worker assets. The earlier portable runner and runtime `a6ae45b4c865bc8b43c1814a3a7bd98ebeb7fe4b` remain historical separate qualifications; they have not been repinned to this commit.

## Remaining work

1. Original author adopts the focused commit into #194725; reviewers assess that updated head and upstream CI runs under the repository's normal policy.
2. Audit/adapt streaming #196903, cancellation #196906, and clarification #196980 individually after the shared recovery change. They are sibling proposals, not a required feature chain. Preserve stream lifetime, exact cancellation target/Stop acknowledgement, and versioned question/answer binding respectively; avoid reintroducing mid-operation token checks.
3. If a combined runtime is subsequently updated, publish its exact source first and then perform a separate portable fresh-checkout qualification. No such qualification is claimed here.

No current-main merge, Windows/macOS/x64/Bun run, real-provider test, dependency-closure attestation, hosted CI success, or maintainer acceptance is claimed. Both builds retain their existing nonfatal Control UI size warnings; no limits were relaxed.
