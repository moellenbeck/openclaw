# A2A test correction and PR-context evidence

For [OpenClaw PR #178824](https://github.com/openclaw/openclaw/pull/178824), reviewed head `ab40f9f87bb426aadad9a548b8b57ed2aa4af781`. Checks ran on 2026-12-22; handoff prepared on 2026-12-23.

## Changes for the author

The source-only commit preceding this evidence commit changes `src/channels/plugins/a2a-task-read.test.ts`:

- Fix `typescript/no-misused-promises` in the HTTP peer fixture. The Node request listener stays synchronous, invokes the async handler, and explicitly destroys the response if that handler rejects.
- Describe the Gateway regression as using supplied lifecycle revisions; it does not execute a real `sessions.reset`.
- Check the returned task ID, peer, state, flags and text instead of accepting any non-null success payload.

No production code, existing refusal assertions, peer-request counts or lint rules are changed. All existing test cases are retained. The final [patch](test-fix.patch) applies to the reviewed head. The intermediate lint failure is retained under [evidence/intermediate](evidence/intermediate).

The separate [PR-body patch](pr-body.patch) renames `## Review follow-up and verification` to `## Evidence`. Apply only that heading change to the live PR description; preserve the author's 2026-12-22 test update and all other text. This addresses the structural context check, not the remaining runtime-proof requirement. [Vera's comment](https://github.com/openclaw/openclaw/pull/178824#issuecomment-7984281603) independently identifies the same heading problem.

## Executed results

| Check | Result |
| --- | --- |
| Unchanged reviewed-head test file | 26/26 passed; wrapper wall time 137.291 s |
| Final corrected test file | 26/26 passed; wrapper wall time 91.625 s |
| Final formatting | Passed on the test and Gateway source files |
| Final type-aware lint | 0 warnings, 0 errors; 292 rules on the two files |
| Original PR-body context check | Exit 1: missing Evidence section |
| Proposed heading with the same policy | Exit 0 |
| Source integrity | 69,848 regular source files matched before and after the unchanged-head and final runs |

See [machine-readable results](results.json), [source lineage](source-lineage.json), and [recorded outputs](evidence). Test stdout is retained with ANSI colors removed; [export origins](export-origins.json) records original hashes and transformations. These are contributor-reported local results, not hosted CI attestations.

The context-check execution used policy commit `4425d7df7cb1d8f379ae96cbe32c56bc7ec3d4ef` and the PR body captured on 2026-12-22. The heading patch exported here is refreshed against the live 2026-12-23 body. The newer [hosted job](https://github.com/openclaw/openclaw/actions/runs/51084245897/job/157737086723) also reports the missing Evidence section. No fresh policy execution on the latest body or hosted green result is claimed.

## Environment and scope

All target code ran in fresh credential-free Docker containers: Linux arm64, Node 24.22.1, pnpm 12.15.0, synthetic fixtures, no network, no host mounts, no exposed ports, non-root user and dropped capabilities. The fixture HTTP traffic stayed on container loopback. Task-owned containers were removed after each run.

The retained image contains the direct parent `62678c1d413ef7ed08130bb47eeba966509eaab2`. Only the two files changed by the reviewed commit were overlaid from that pinned public source, then the final test correction was applied. All other source hashes were retained and checked. The archive hash in the source-check outputs identifies the parent archive. Dependencies and generated SDK declarations were retained, not installed from scratch for this check.

The final commands, inside that isolated prepared checkout, were:

```sh
node scripts/run-vitest.mjs src/channels/plugins/a2a-task-read.test.ts --maxWorkers=1
node scripts/run-format.mts --check src/channels/plugins/a2a-task-read.test.ts src/gateway/server-methods/send.ts
node scripts/run-oxlint.mjs --openclaw-focused-config --type-aware --tsconfig config/tsconfig/oxlint.json --report-unused-disable-directives-severity error --threads=1 src/channels/plugins/a2a-task-read.test.ts src/gateway/server-methods/send.ts
```

The standard lint wrapper first rebuilt SDK declarations and exposed the existing callback error. The final run reused the retained declarations with the same checker, type-aware rules and tsconfig. The formatter's standard wrapper fell back to oxfmt because the pinned Bun download was unavailable without networking. No Bun parity or full standalone TypeScript build is claimed.

The outer inventory guard reported unrelated container cleanup during two runs; it was separate from the recorded test/check exits. Task cleanup succeeded, and the original persistent container inventory was preserved. The local orchestration helper now records concurrent inventory differences separately. Private container identities and host inventory are excluded from this export.

## Remaining requirements

This does not supply the missing packaged Gateway/reset/replay proof on the reviewed implementation. It also does not settle SDK-owner acceptance or legacy compatibility. The [existing ClawSweeper review](https://github.com/openclaw/openclaw/pull/178824#issuecomment-6303417079) remains the source of those requirements. The earlier real-Gateway evidence applies to its separately identified diagnostic patch.

No new PR or review request is part of this handoff. The source correction is provided as a separate commit so the PR author can cherry-pick it without the evidence directory. The author or a repository maintainer must edit the PR body; the contributor account cannot edit that foreign PR.
