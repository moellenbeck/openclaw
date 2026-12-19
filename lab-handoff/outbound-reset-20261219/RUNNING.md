# Running the recorded harness

The [original harness](harness/run.mjs) and [Docker runner](run-proof.py) are unchanged from the recorded runs. The runner requires an already built, credential-free Linux image with:

- the selected exact OpenClaw source and its completed build under `/work`;
- Node `24.22.1`, user `node`, and the tested dependencies installed from that source's lockfile;
- this harness at `/tmp/reset-proof.mjs`;
- no declared volumes and no pre-existing `/home/node/a2a-reset-proof` directory;
- only `NODE_OPTIONS`, `PATH`, `NODE_VERSION`, and `YARN_VERSION` in the inherited image environment.

The recorded local image tags/IDs are in [images.json](evidence/images.json). They are not registry images and cannot be pulled by another contributor. Source archives and full manifests were preserved locally; the public archive URL and selected hashes are recorded in the main report. A recipient must supply and qualify their own compatible build image before executing the runtime command. Image construction is not a verified public cold-start workflow supplied by this handoff.

Recorded invocations, from this directory on the original lab host:

```sh
python3 run-proof.py --image a2a-outbound-reset:62678c1d413e --protocol v1 --variant candidate --output evidence/candidate-v1
python3 run-proof.py --image a2a-outbound-reset:62678c1d413e --protocol legacy --variant candidate --output evidence/candidate-legacy
python3 run-proof.py --image a2a-outbound-reset:e5d573bb76de --protocol v1 --variant parent --output evidence/parent-v1
python3 run-proof.py --image a2a-outbound-reset:62678c1d413e-diagnostic --protocol v1 --variant diagnostic --output evidence/diagnostic-v1
python3 run-proof.py --image a2a-outbound-reset:62678c1d413e-diagnostic --protocol legacy --variant diagnostic --output evidence/diagnostic-legacy
```

For new runs use unused output directories: the runner rejects existing ones to preserve evidence. The first three recorded invocations exit 1 at the regression boundaries described in the report. The two corrected runs exit 0. No automatic retry converts a failed assertion into a pass.

OpenClaw runs only in the new Docker container, with `--network none`, no mounts or published ports, dropped capabilities, and resource limits. Model, peer and Gateway communicate only on loopback inside that container. Synthetic fixture tokens are defined in the harness; no real service credentials are supplied. Runtime state is newly created in the container's writable layer, with no reused volume. All task-owned containers were removed after copying evidence.

The harness bounds operations and shuts down its Gateway and fixture servers on success or failure. The runner also has a 20-minute overall limit and removes only its own container ID. New local evidence contains generated device material and synthetic transcripts in `runtime/state/`; keep those local. This handoff's public export was prepared separately using an explicit file allowlist.
