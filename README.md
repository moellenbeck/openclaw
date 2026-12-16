# Portable OpenClaw A2A proof lab

Run the published A2A lab source through a real Gateway, native message tools,
HTTP/SSE and official JavaScript/Python clients with synthetic peers and model
responses. No existing OpenClaw installation, lab image or seeded volume is
required. This is a standalone harness, not a feature PR against current main.

## Run

Prerequisites: Node.js 24+ for this authored orchestration code, Git to obtain a
clean checkout, and local Docker with Compose v2 and BuildKit. Allow at least
14 GiB of Docker memory and 24 GiB free disk space before building (2 GiB for
`--reuse-build`). The runner checks the report filesystem; Docker's image store
may be on a different filesystem and also needs sufficient space. These are
preflight minima, not guaranteed maximum usage. Dependency download caches are
discarded inside the install layer; installed dependencies remain. The initial
qualified platform is **Linux/ARM64 containers**, including
Docker Desktop on Apple Silicon. AMD64, emulation, Windows and remote Docker
engines are not qualified; the runner refuses a non-ARM64 Docker engine.

The public harness lives on its own branch in the author's fork. It has a
standalone directory layout and does not contain the OpenClaw source tree:

```sh
git clone --single-branch --branch contrib/a2a-portable-lab-20261216 https://github.com/moellenbeck/openclaw.git openclaw-a2a-portable
cd openclaw-a2a-portable
```

For an immutable reproduction, check out the exact public commit linked in the
[coordination handoff](https://github.com/openclaw/openclaw/issues/223738) before
running the command below.

If received as a Git bundle, clone it with
`git clone -b main openclaw-a2a-portable.bundle openclaw-a2a-portable` and enter
the resulting directory. A source archive is also runnable but has no Git metadata.

From a clean checkout of this directory:

```sh
node run.mjs --cold
```

The command downloads the pinned source archive and public dependencies, builds
four images, generates a fresh configuration and state volume, runs the proofs,
writes `runs/<unique-project>/REPORT.md` and `report.json`, then removes its own
containers, networks and volume. A failed stage returns a nonzero exit code and
retains logs and a failure report. Run from a path with spaces is supported.
On failure, bounded service logs and container status are captured before cleanup.

Normal subsequent builds can reuse BuildKit layers:

```sh
node run.mjs
```

To rerun the Gateway suite using already-built images, with new state:

```sh
node run.mjs --reuse-build
```

Reuse fails unless every image exists and has the exact current input fingerprint.
It is reported as reuse, not a new build. `--output DIRECTORY` chooses a new,
nonexistent report directory outside the checkout or under `runs/`. Existing
output directories are never overwritten. `--cold` and `--reuse-build` cannot
be combined.

## Pinned inputs and provenance

`inputs.json` fixes the published runtime commit
`a6ae45b4c865bc8b43c1814a3a7bd98ebeb7fe4b`, source archive SHA-256, Node/Python
base-image digests and SDK versions. BuildKit verifies the archive checksum.
OpenClaw uses its exact frozen pnpm lock and package-manager integrity. The JS
client uses a committed npm lock with integrity values; the Python client uses
exact versions and `--require-hashes` for its ARM64 dependencies.

The worker bundle also embeds Darwin native addons. Before isolation, the pinned
OpenClaw helper fetches their exact versions and verifies their SHA-512 lockfile
integrity; the report records the resulting addon hashes. This does not claim
that the lab itself is qualified on Darwin or AMD64.
The full product build runs with networking disabled after dependency installation
and this explicit asset preparation.
The runtime records its source commit. Before startup, the runner verifies that
build identity and 46 changed runtime-source hashes against
`expected-runtime-sources.json`. Reports include image IDs, input fingerprints,
stage durations and exit statuses. They establish the exact inputs used, not
byte-reproducible image IDs: build timestamps and environment details can differ.
Public registry availability remains a prerequisite; there is no silent version
fallback or dependency substitution. Some pinned dependencies download native
binaries during installation; their own installers govern those downloads.
The lab does not claim that every build input is archived locally.

## Isolation and cleanup

Only authored harness code runs on the host. OpenClaw, package installation,
builds, native CLI actions and official SDKs execute in containers. No host
credential directories, Docker socket or existing OpenClaw data are mounted into
them. Runtime Gateway/model/peer/SDK services use an internal Docker network.
A fixed-target ingress proxy alone joins a frontend network and binds an
automatically assigned port on `127.0.0.1`. Builds need public network access;
runtime model calls stay inside the fixture network.

Services run without capabilities, with read-only root filesystems. Gateway
state is a new labeled volume. The fixed `a2a-lab-synthetic-*` values are public
fixture tokens and must never be used in a real deployment. Native doctor
migration runs only against this fresh synthetic configuration.

SIGINT/SIGTERM and ordinary failures join the active child before cleanup.
Cleanup verifies resource labels before deleting anything. No global prune or
cleanup of unrelated resources occurs. Images and BuildKit cache are retained
for reuse. SIGKILL, host power loss or a disconnected Docker daemon cannot run
the cleanup handler: use the exact project and Compose file from `report.json`
and `compose.json` to inspect and remove only that abandoned run.

## Proof scope

- Text-only defaults, rejected raw/URL input before model or peer file I/O,
  visible reply omission; then explicitly enabled bounded raw files.
- Native file-only image intake, mixed text/file order, exact returned bytes,
  official JS SDK round trip, message-tool file sends, restart and isolation.
- Host-attested source receipts, reset/restart rejection, foreign/forged source
  rejection with zero provider I/O, and explicit operator reconciliation.
- Outbound results/errors, questions and continuations, streaming/replay, push,
  listing, interrupted-task recovery and JS/Python interoperability.
- Native media expiration of an aged real staged input with a fresh control.

The model is deliberately synthetic. This does not prove image understanding,
LLM quality, full A2A conformance, current-main integration, independent review,
private plugin compatibility or cross-platform correctness. It does not
reproduce the old lab's hosted-download upgrade history because fresh state has
no historical downloads. Previous unit/type/lint and SDK inventories remain
separate historical evidence; this command does not claim to rerun them.

The native crash-loop guard can activate after intentional crashes. The scoped
readiness helper checks the fixed lab config path and synthetic token, then uses
the existing operator channel-start action only after the exact native safe-mode
response. It probes the authenticated API directly: public discovery can return
404 while that API reports safe mode. It does not disable or alter the guard.
The final retention proof waits for native maintenance after the last restart;
it does not delete the expired fixture itself.

Optional [cleanup fault controls](qualification/README.md) exercise interruption
and Gateway failure against newly created labeled projects.

## Origin and maintenance

The fixture/proof scripts are adapted from the authored OpenClaw A2A Lab harness
associated with [coordination issue #223738](https://github.com/openclaw/openclaw/issues/223738).
The published runtime and its provenance are in the
[lab handoff](https://github.com/moellenbeck/openclaw/blob/2dcbb2e5584cd98c738b7711d8a676a6d0699593/lab-handoff/README.md).
Production source is fetched unchanged; this harness adds no OpenClaw runtime API.

The [qualification report](QUALIFICATION.md) contains the successful cold run,
provenance, isolation checks and cleanup fault controls. The included evidence
is synthetic and can be inspected without starting Docker.

## Public export

[PUBLICATION.md](PUBLICATION.md) records the relationship to the qualified local
checkout and the limited metadata redactions in exported evidence. The runner
and every functional build/proof input are byte-identical to the qualified
checkout. Original local Git history is not included in this public branch.
OpenClaw-derived material retains its [MIT notice](LICENSE).
