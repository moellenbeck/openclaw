# Executed commands and replay limits

These commands were run inside the task's credential-free Docker containers at
`/work`, never on the host. This is a record of the tested procedure, not a
qualified public cold-build recipe. The local prepared image contains frozen
dependencies and pinned native worker assets; it is not publicly distributed.

Run the normal repository lint wrapper first to prepare SDK declarations for
the package-boundary type check. The scoped configurations are in `evidence/`;
place them under `/work/.artifacts/authority-proof/`. The retained test artifact
is the final wrapper aggregate plus its process index. Its absolute `/audit/`
paths describe the original container and are not public URLs.

```text
OPENCLAW_VITEST_RUNTIME=node OPENCLAW_NODE_TEST_PLAN_CONTINUE_ON_FAILURE=1 node scripts/run-vitest.mjs extensions/a2a --maxWorkers=1 --reporter=json --outputFile=/audit/reports/final.json
node scripts/run-tsgo.mjs -p extensions/a2a/tsconfig.json --incremental --tsBuildInfoFile /tmp/a2a-production.tsbuildinfo
node scripts/run-tsgo.mjs -p .artifacts/authority-proof/tsconfig-tests.json --incremental --tsBuildInfoFile /tmp/a2a-tests-final.tsbuildinfo
node scripts/run-oxlint.mjs --tsconfig tsconfig.extensions.json extensions/a2a/src/channel.ts extensions/a2a/src/inbound.ts extensions/a2a/src/peer-authorization.ts
OPENCLAW_LINT_TOOL=oxlint node scripts/run-oxlint.mjs --tsconfig test/tsconfig/tsconfig.extensions.test.json extensions/a2a/src/http.test.ts extensions/a2a/src/inbound.test.ts extensions/a2a/src/peer-authorization.test.ts
pnpm exec oxfmt --check extensions/a2a/src/channel.ts extensions/a2a/src/inbound.ts extensions/a2a/src/peer-authorization.ts extensions/a2a/src/http.test.ts extensions/a2a/src/inbound.test.ts extensions/a2a/src/peer-authorization.test.ts extensions/a2a/README.md
GIT_COMMIT=ff374cfdd1d915c0a99197972b968334998d9235 pnpm build
pnpm test:extensions:memory -- --extension a2a --skip-combined --concurrency 1 --json /tmp/a2a-memory-final.json
```

## Gateway harness

Use a fresh non-root Docker container with the exact source built at `/work`,
`--network none`, no host mounts or published ports, `--cap-drop ALL`,
`--security-opt no-new-privileges:true`, and appropriate memory/PID limits.
Only synthetic loopback services are used. Copy `gateway-proof/run.mjs.txt`
to `/tmp/authority-proof-runner.mjs` and run:

```text
A2A_AUTHORITY_PROOF_VARIANT=candidate node /tmp/authority-proof-runner.mjs
```

The harness fails if `/home/node/a2a-authority-proof` already exists. Extract
that directory, including logs on failure, before removing only your own
container. Expected outcome: exit 0, `report.json` with `success: true`, three
model calls and Gateway exit 0. Use a separate fresh container built from the
parent commit for the baseline. Both passed in the recorded runs; see the
README's explanation of deferred config publication.

The recorded candidate image ID is
`sha256:f3199cd984727e78675d08651fd1382524179dbfdb7b5ed7f130b87d4e02c73d`.
It is a local identity, not a registry address. No claim is made that another
machine can pull it or reproduce this run with one public cold-start command.
