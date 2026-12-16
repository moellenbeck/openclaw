# A2A lab evidence for maintainer decisions

This snapshot supplies author-run evidence for source-authorized outbound tasks
and bounded raw file exchange. It extends the historical lab shared in
[coordination issue #223738](https://github.com/openclaw/openclaw/issues/223738).
It is a combined experimental source snapshot, not a standalone merge candidate.

The tested runtime is `a6ae45b4c865bc8b43c1814a3a7bd98ebeb7fe4b`.
The evidence commit adds only this directory; it does not change that runtime.

| Discussion | Evidence and concrete decision |
| --- | --- |
| [Outbound PR #178824](https://github.com/openclaw/openclaw/pull/178824) | [Source receipts and reset behavior](OUTBOUND.md): decide the host-attested lifecycle boundary and the preferred contribution to the existing PR. |
| [Raw-file issue #218614](https://github.com/openclaw/openclaw/issues/218614) | [Raw-only contract](RAW-FILES.md): decide opt-in, byte limits, retention coupling and visible omission before extracting a standalone contribution. |
| [ListTasks PR #223764](https://github.com/openclaw/openclaw/pull/223764) | Already submitted separately. Its code remains unchanged; owner acceptance and hosted workflow approval are outstanding. |

## Source lineage

- Historical published combined lab: `4b9055fd9461440fdae2be0fb4f85812d658b9c8`.
- Listing/client lab baseline: `33e04857aa718c609800336191106f18a3144f55`.
- Source receipts: `e1c55f597e900c002f12e2c4f9b14b439fde9061`.
- Bounded raw files: `a6ae45b4c865bc8b43c1814a3a7bd98ebeb7fe4b`.

Source-receipt work adapts the contract in dankarization's PR #178824 at
`c2813985e451aab827e988ce32d96e82cff51098` under OpenClaw/MIT; it is not a full
merge of that PR. Existing source history and license remain intact.

## Evidence and limits

The final raw runtime passed 251 A2A tests and six cold-config tests, required
type/lint/format checks, a full build and 19 serial Gateway proof steps. The
Gateway tests use actual HTTP, SSE, native message tools and SDK clients with
synthetic model/peer fixtures. They do not measure model quality, certify full
A2A conformance or establish current-main integration. No production service or
paid provider was used. Hosted CI success is not claimed.

[Proof assertions](proof-source/README.md),
[exported observations](evidence/observations.json),
[validation excerpts](evidence/validation-excerpts.json),
[raw acceptance](evidence/raw-acceptance.json),
[source manifests](evidence/raw-source-manifest.json) and
[SDK coverage limits](OUTBOUND.md#sdk-impact) preserve the scope of each claim.
Counts from overlapping test reruns are not added together.

The JSON exports retain selected result summaries, not conversations, session
identifiers, credentials or full runtime logs. Their provenance includes hashes
of the locally retained original files. Hashes establish provenance, not an
independent review of unexported logs. `export-manifest.json` checks every file
in this evidence directory except the manifest itself.

## Reproduction boundary

The complete source is in this Git tree and its pinned ancestors. Inspect the
separate source-receipt and raw-file commit ranges before attempting reuse.
The original Gateway harness relies on local Docker base images and seeded lab
volumes; this evidence export is not a portable one-command runner and does not
publish those images or state. The original complete logs and harness are
retained locally. A standalone contribution must be extracted onto the agreed
upstream base, then independently built and exercised in secretless isolation.

The open decisions are product/SDK ownership decisions. Successful author-run
lab checks do not substitute for their acceptance or for upstream CI.
