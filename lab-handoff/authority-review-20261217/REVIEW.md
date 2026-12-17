# Independent local review

Base: `c49e8189c7c3f37b1ffab19931a670a339180d53`.
Read-only review of the production diff and its callers, performed separately
from implementation on 2026-12-17. No blocking correctness findings.

- The pre-body transport filter remains separate from authoritative admission
  after body read. Only the authenticated peer name reaches RPC processing;
  completed responses are not overwritten by later authentication decisions.
- Fresh authentication remains fail-closed for unsupported accounts, stopped
  channels, missing/disabled configuration, unresolved tokens and config-owner
  failure. Peer-scoped task lookup is unchanged.
- The channel AbortSignal is checked at inbound entry, after ingress and
  envelope preparation, and forwarded as a lifecycle guard to native dispatch.
  Inbound entry also covers the detached microtask handoff.
- Native propagation remains in `src/channels/turn/execution.ts`,
  `src/channels/turn/lifecycle.ts`, and
  `src/auto-reply/reply/dispatch-from-config.prepare-operation.ts`.
  Native run admission and Stop owners are unchanged.
- Task-store admission, stop, terminal persistence, recovery and replay
  contracts are unchanged. A genuine interrupted preparation is failed work,
  not a retroactive peer-authentication rejection.
- Retired authorization callback/type/error symbols have no remaining callers.

One wording correction was accepted: the inbound comment now says
“Retain the channel lifetime independently of the admitted peer credential.”
This avoids implying that native Stop owners cannot end a run.

The reviewer did not execute tests. Actual test/build/Gateway outcomes are
recorded separately in the implementation report and evidence files. The
Inbound fixture's native dispatch sink is a boundary proof; it does not by
itself prove native queue execution.
