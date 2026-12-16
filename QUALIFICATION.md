# Qualification

Passed on 2026-12-16 against runtime
`a6ae45b4c865bc8b43c1814a3a7bd98ebeb7fe4b`.
The tested harness checkout was `407c26fdd9466f5034902e7c28f9fb5e311bc835`.

## Reproduction proof

A clean `git clone --no-local` checkout in a path containing spaces ran:

```sh
node run.mjs --cold
```

All **54 stages passed**, including a fresh public dependency install,
the complete offline product build, four independently built images, runtime
source/commit verification, real Gateway and official JS/Python SDK proofs,
native retention and cleanup. The runtime started with a new labeled volume.
No existing OpenClaw lab image or state was used as an input. Public base-image
layers may already be cached; `--cold` disables BuildKit build-layer reuse.

- [Full cold-run report](qualification/evidence/clean-run/REPORT.md)
- [Machine-readable report and provenance](qualification/evidence/clean-run/report.json)
- [Actual container/network/volume isolation](qualification/evidence/runtime-isolation-final.json)
- [Qualification summary](qualification/evidence/summary.json)

The Gateway proofs cover default-off/raw-file admission, exact file bytes,
source receipts and zero-I/O denials, outbound calls, questions, streaming,
replay, push, listing, crash recovery and cross-language interoperability.
Recovery used the native operator channel-start action after intentional crashes;
no crash-loop protection was disabled. Native maintenance removed the aged
staged file and retained its fresh control. Final pending model streams: **0**.

## Failure and interruption

Both lifecycle controls used exactly the same four image IDs as the cold run.
Each created another fresh project, with four running services and a fresh state
volume present before fault injection.

| Control | Expected result | Observed cleanup |
| --- | --- | --- |
| SIGTERM during Gateway readiness | `interrupted`, exit 130 | All project containers, networks and volumes removed |
| Kill only the new Gateway during readiness | `failed`, exit 1 | All project containers, networks and volumes removed |
| Recovery requested without the fixed lab environment | Refused, exit 1, network disabled | Probe container removed |

[Lifecycle control results](qualification/evidence/lifecycle-controls/cleanup-controls.json),
[signal report](qualification/evidence/lifecycle-controls/cleanup-signal/REPORT.md),
[Gateway-failure report](qualification/evidence/lifecycle-controls/cleanup-gateway-failure/REPORT.md),
[scope guard](qualification/evidence/recovery-scope-control.json).
Repeat the deliberate fault controls with the [qualification helper](qualification/README.md).

The three protected existing Gateway containers retained their IDs, images and
start times. All 83 original source hashes and 46 published changed runtime hashes
were preserved. Every one of the 11 projects created during this work had zero
remaining containers, networks or volumes at the final check.
[Preservation check](qualification/evidence/preservation-check.json).
Images and build cache are intentionally retained.

## Limits and evidence identity

Qualified environment: Linux/ARM64 containers on macOS, Node.js v24.18.0
on the host, 10 Docker CPUs and approximately 16 GiB Docker memory. The Gateway
runs the pinned Node.js 24.22.1 image. AMD64, emulation, Windows and remote Docker
engines were not qualified. This is a functional reproduction proof, not a
bit-for-bit image-build or performance claim. Synthetic fixtures do not establish
LLM quality, complete A2A conformance or compatibility with current upstream main.

Documentation and this evidence were appended after the tested checkout; the
runner, image inputs and functional scripts remain unchanged from that commit.
The reports retain the exact tested checkout hash, input hashes and image IDs.
Earlier failed/canceled diagnostic runs remain in the original workspace and
were not substituted for this successful cold run. No new upstream PRs or
comments were published as part of this qualification.

## Public evidence export

This is a metadata-redacted export of the local qualification package.
See [publication provenance](PUBLICATION.md) and its per-file SHA-256 manifest.
The local tested/package commit identifiers above are provenance identifiers;
the public harness has a separate Git history. Test results are from the
qualified run, not a second run of this documentation/evidence export.
