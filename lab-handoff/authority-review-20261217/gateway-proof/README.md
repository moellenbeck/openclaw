# Real Gateway / ordinary config reload proof

Run only in a fresh credential-free Linux Docker container, `--network none`,
without host mounts or published ports, from the exact built source at `/work`.
Copy `run.mjs` into the container (for example `/audit-proof/run.mjs`), then:

```text
docker exec -e A2A_AUTHORITY_PROOF_VARIANT=baseline <own-container> node /audit-proof/run.mjs
```

Use a distinct fresh container for the candidate and set variant to `candidate`.
`/home/node/a2a-authority-proof` must not exist; root creation fails closed instead of reusing state.
Optional `A2A_AUTHORITY_PROOF_ROOT` selects another fresh writable path. The lead
owns Docker creation, execution, evidence extraction, and container cleanup.

The harness owns only its Gateway child and synthetic OpenAI completion server
on container-loopback. It initializes synthetic config through normal Doctor,
starts the real built Gateway, completes a seed task, holds a real native model
request in a blocking A2A batch, then rotates the peer credential by an atomic
write to the normal watched config file. It waits for the real reload owner's
decision before releasing the model response. It checks final batch artifacts,
retained results after reload, old/new credential behavior, foreign peer denial,
same-message replay without another model call, and a fresh post-reload run.
It terminates its Gateway gracefully and retains `<proof-root>/report.json`,
`gateway.log`, and `doctor.log`, even on assertion failure. Fixture inputs and
outputs are synthetic; no tools are called and no external model service is used.

## Distinguish the causes

The source's `server-reload-hot.ts` calls
`waitForActiveWorkBeforeChannelReload` before ordinary config publication
(`commitRuntime` at approximately line 580). Thus token publication may be
deferred until the admitted HTTP/native work completes. Plugin lifecycle can
also defer replacement earlier. The harness records `reloadWhileHeld`, exact
reload log lines, channel restart observation, and model connection lifetime.
It does not disable shutdown, call private config publication APIs, or introduce
test hooks to force a desired interleaving.

The original implementation may pass this real reload scenario because its
runtime never exposes the rotated token until work finishes. In that case this
is **production lifecycle integration proof**, not a red/green reproduction of
the token callback bug. The deterministic HTTP and Inbound regression tests
remain the red/green proof. Both original and candidate must retain their exact
source/build provenance and separate reports; never represent a green original
run as a failing reproduction.

The harness currently treats a dropped admitted response or non-COMPLETED
result as a failure with preserved evidence. It does not fake a completed result
after a genuine shutdown. A lifecycle-caused failure needs inspection against
the owner contract before changing the acceptance claim.

No OpenClaw code or this harness was executed by the authoring sub-agent.
