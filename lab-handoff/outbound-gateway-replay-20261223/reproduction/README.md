# Repeat the fixed-head Gateway proof from public inputs

Requirements: Python 3.10 or later on the host; a running Linux arm64 Docker engine with at least 8 GiB available memory and approximately 25 GiB free disk space; public GitHub, container-registry and package-registry access. Docker Desktop on Apple Silicon is the qualified environment. This recipe deliberately refuses other Docker architectures; x86 and emulation are not qualified.

From a clean checkout, enter this package directory and run:

```sh
python3 reproduction/run.py --output /tmp/openclaw-a2a-proof-$(date +%Y%m%d-%H%M%S)
```

The output directory must not already exist. Python uses only its standard library. No OpenClaw, Node, package-manager or provider installation is required on the host. No API credentials, paid services or existing local lab images are required. The recipe does not read host `.env`, npm configuration, OpenClaw state or model credentials into containers.

## What the command does

1. Downloads the exact public source archive in [inputs.json](inputs.json), verifies its SHA-256, and hashes every regular source file.
2. Pulls the digest-pinned official Node image and starts a fresh, resource-limited container without host mounts or published ports. The only root preparation creates a work-directory symlink and Corepack shims; source installation and build run as `node`.
3. Starts with absent source, dependency and package-cache directories, checks source hashes, and runs the pinned Corepack/pnpm version with `pnpm install --frozen-lockfile`. This is a new dependency installation, without importing a lab image or a pnpm/build cache.
4. Prepares the upstream lockfile-pinned cross-platform worker assets, disconnects the container from its download network, runs full `pnpm build`, and checks all source hashes again.
5. Saves a uniquely tagged local runtime image and removes the build container. Separately starts two new `--network none` containers, one per protocol, to execute the unchanged synthetic Gateway harness. Each creates a previously absent state directory. No Docker volumes are used or shared.
6. Cross-checks real session RPC outputs, native-tool observations and peer traffic, verifies cleanup, and creates `verification.json` plus a bounded `shareable/` export.

Each runtime must pass the complete sequence in the [proof scope](../PROOF-SCOPE.md). It exercises the real packaged Gateway and native message tool, with synthetic model and peer fixtures on container loopback. The same-key observation remains at supported tool hooks with source-traced Gateway forwarding; this recipe does not add internal transport instrumentation or change production source.

## Results, failures and cleanup

The command exits nonzero on download, integrity, installation, build, runtime, verification or cleanup failure. Individual command outputs and timings remain under `build/`; runtime diagnostics remain under `evidence/`. Ordinary exceptions, timeouts and handled interruption paths remove only the containers created for that attempt. Existing lab containers, images and volumes are never pruned or replaced. Abrupt host/daemon loss or an uncatchable process kill can require manual removal of the attempt's recorded container ID.

The unique `a2a-public-replay:<suffix>` image is retained for audit and further local use. Its name and immutable ID are recorded in `build/result.json`; remove that exact image manually when no longer needed. There are no persistent runtime volumes to clean up.

Keep the full output directory local: it includes generated synthetic Gateway/device state and raw logs. Share only a reviewed `shareable/` export. The export contains selected outcomes, protocol traces, tool metadata, source/build provenance and hashes, not full state or generated device keys.

## Reproducibility limits

The source archive, official base image and package-manager version are pinned; dependencies use the upstream frozen lockfile and its integrity checks. Upstream installation scripts and external registry availability still apply. Public image layers may already be present in Docker's content-addressed image store; no OpenClaw dependency or compiled-output cache is reused. Bit-for-bit identical image IDs, offline installation, other operating-system/CPU combinations, official SDK interoperability and hosted CI attestation are not claimed. A contributor repeating this command is still a contributor-run reproduction, not an independent maintainer approval.
