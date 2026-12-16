# Source-authorized outbound tasks: evidence and decision

The lab now binds model access to outgoing task results and continuations to a
host-attested source. This supersedes the peer-configured-only behavior described
in our earlier comment on [PR #178824](https://github.com/openclaw/openclaw/pull/178824#issuecomment-7752865323).

## What the real Gateway showed

In the tested lab, `sessions.reset` preserves the session ID and changes
`lifecycleRevision`. A negative control using the first receipt implementation
without revision binding allowed the old task to be read after reset. The final
lab binds the receipt and send cache to the host-attested revision as well as
the source identity; the old access is denied before peer I/O.

This is a demonstrated boundary in our integrated lab. It is not a claim that we
executed the unmodified PR head or reproduced a production vulnerability.

The final native message-tool proof permits the originating source and denies
foreign sessions, peers, forged identity, unauthorized continuations, post-reset
and post-restart access. Its forbidden-access checks report zero provider I/O.
An explicit operator can reconcile results after the volatile receipt is lost.
The same proof passes again in the final raw-file runtime.

See the `source-negative-control`, `reset-negative-control`, `source-lifecycle`
and `source-lifecycle-on-raw-runtime` entries in
[observations.json](evidence/observations.json).

## Local contract

The Gateway attests agent, session and lifecycle revision from the live turn
capability. Model-supplied identity does not authorize access. Receipts bind the
remote task/context to the source, account, peer, endpoint and credential
fingerprint. They are volatile, bounded to 500 entries and 24 hours, and cleared
on shutdown. Credentials themselves are not stored in receipts.

Each new read or continuation needs admission. Receipt expiry alone does not
discard an already admitted matching response or mask its transport error;
task reassignment and shutdown still invalidate in-flight access. Missing read
authority after a confirmed send produces an operator-reconciliation hint;
it does not turn the confirmed send into a request to resend.

The optional adapter hooks forward live source authority only to opting-in
adapters. Live authority is not serialized into durable queue custody. CLI and
operator access remain explicit and separate from model receipts.

## SDK impact

The scan covered all 186 bundled plugins at source commit
`e1c55f597e900c002f12e2c4f9b14b439fde9061`: 173 complete and 13 partial results,
with 16 unresolved references. Public artifact coverage was 3,225 package
identities: 2,769 complete, 453 partial, three failed and 790 unresolved
references. Private plugins are not covered. The queries had no release cutoff.

Nine canonical export paths were inspected. For example,
`ChannelMessageActionAdapter` had nine public and 15 bundled observed consumers,
24 exact package names combined. These direct matches were type references;
they do not prove execution or compatibility. Only A2A opts into the new hooks
in the local production source. Optional fields preserve the intended source
compatibility, subject to the stated analysis gaps.

## Requested decisions and contribution

1. Should source authority include a host-attested lifecycle generation across
   reset, and should that be represented by the optional hooks or a versioned
   capability owned by the SDK?
2. Are volatile receipt lifetime/capacity, operator reconciliation and separation
   from durable queue custody the intended supported contract?
3. Would the PR author prefer a focused reset-boundary patch and proof cases on
   the existing branch, with automatic task following left as a later slice?

The source-receipt runtime had 14 successful Gateway steps, required source
checks, full build and a qualified cold-import snapshot. The final raw runtime
rechecks the source boundary. Full-scan gaps and original failed attempts remain
recorded locally; no independent execution or maintainer approval is claimed.
