---
summary: "Connect external agents to OpenClaw through the A2A 1.0 JSON-RPC protocol"
read_when:
  - You want an A2A-compliant agent to discover and message OpenClaw
  - You need to configure authenticated A2A peers or outbound agent messages
title: "A2A"
---

The A2A channel plugin connects OpenClaw to other agents through the Linux Foundation [Agent2Agent protocol](https://a2a-protocol.org). External agents discover the gateway through a public Agent Card and submit authenticated text tasks using the A2A 1.0 JSON-RPC binding. OpenClaw can also send messages to configured peer agents.

## Quick setup

Add the bundled plugin to your OpenClaw configuration and define a separate bearer token for each trusted peer:

```json5
{
  channels: {
    a2a: {
      enabled: true,
      advertisedUrl: "https://openclaw.example.com",
      peers: {
        hermes: {
          token: "${A2A_HERMES_TOKEN}",
        },
      },
    },
  },
}
```

Set `A2A_HERMES_TOKEN` to a strong, unique secret in the gateway environment, then restart the gateway. Use your externally reachable HTTPS origin as `advertisedUrl` when the gateway runs behind a reverse proxy. When `advertisedUrl` is omitted, the plugin uses the request origin, honoring forwarded HTTPS only from `gateway.trustedProxies` (the proxy must forward the original `Host`).

## Discover the Agent Card

Fetch the public A2A Agent Card without authentication:

```bash
curl http://127.0.0.1:18789/.well-known/agent-card.json
```

The card advertises the gateway JSON-RPC endpoint, supported text and file input and output, and one skill for each exposed OpenClaw agent. Set `channels.a2a.exposeAgents` to an array of agent IDs to limit which agents appear. If unset or empty, all configured agents are advertised.

`/.well-known/agent.json` returns the same card for older A2A clients.

## Send a task

Send an authenticated `SendMessage` JSON-RPC request to `/a2a/v1`:

```bash
curl http://127.0.0.1:18789/a2a/v1 \
  -H "Authorization: Bearer $A2A_HERMES_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "jsonrpc": "2.0",
    "id": "request-1",
    "method": "SendMessage",
    "params": {
      "message": {
        "messageId": "message-1",
        "role": "ROLE_USER",
        "parts": [{ "text": "Summarize my latest project updates." }]
      }
    }
  }'
```

By default, the request waits for the agent response. A completed response contains a task with the reply in its artifact:

```json
{
  "jsonrpc": "2.0",
  "id": "request-1",
  "result": {
    "task": {
      "id": "<task-id>",
      "contextId": "<context-id>",
      "status": {
        "state": "TASK_STATE_COMPLETED",
        "timestamp": "2026-01-01T12:00:00.000Z"
      },
      "artifacts": [
        {
          "artifactId": "<artifact-id>",
          "parts": [{ "text": "Here are your latest project updates..." }]
        }
      ],
      "history": []
    }
  }
}
```

Include `message.contextId` on subsequent requests to continue the same conversation with a new task. Omit `message.taskId` for a new task. Use it only to answer an existing `INPUT_REQUIRED` task as described below. Context IDs can contain letters, numbers, periods, underscores, colons, and hyphens, and must not exceed 128 characters.

If `message.taskId` is supplied, unknown, expired, or other peers' task IDs return JSON-RPC error `-32001`. An owned task with a conflicting `message.contextId` returns `-32602`. A continuation requires a stable `message.messageId` and a task waiting for ordinary input; other states return `-32004`.

To return immediately while the agent continues working, add `"configuration": { "returnImmediately": true }` alongside `"message"` in `params`. The task initially reports `TASK_STATE_WORKING`. Requests that exceed `replyTimeoutMs` also return the current working task instead of canceling it.

When another turn is active in the same context, the new task queues behind it. Its reply
and terminal state remain attached to the original task ID, so the peer can keep polling
`GetTask`. Queued replies do not require an outbound peer URL or start a reverse-direction message.
In `steer` queue mode, a message steered into the active turn settles its own task when that
turn ends, with the replies the turn delivered after the message joined it, or
`TASK_STATE_FAILED` if the turn fails or is stopped.

When the agent yields to subagents, the original task stays working until the resumed
turn finishes. Poll `GetTask` to receive its answer on the same task. Waiting
acknowledgments do not complete the task, and no outbound peer URL is required.
If delivery was denied when the turn started, the task can complete without answer text.
Resetting the requester before delivery fails the retained task, even if its answer is ready.

Older clients can use `message/send` as an alias for `SendMessage`.

## Poll a task

Poll a task by sending its ID to `GetTask`:

```bash
curl http://127.0.0.1:18789/a2a/v1 \
  -H "Authorization: Bearer $A2A_HERMES_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "jsonrpc": "2.0",
    "id": "poll-1",
    "method": "GetTask",
    "params": { "id": "<task-id>" }
  }'
```

The task transitions from `TASK_STATE_WORKING` to `TASK_STATE_COMPLETED`, `TASK_STATE_FAILED`, or `TASK_STATE_REJECTED`. Older clients can use `tasks/get` as a compatibility alias.

Native `ask_user` questions interrupt the task with `TASK_STATE_INPUT_REQUIRED`.
The question appears in `status.message`; the waiting request or stream returns
at this point. Send the answer with `SendMessage`, the same `message.taskId`, and
a new stable `message.messageId`. For multiple questions, use one `question-id:
answer` line per question. Native validation and sender authorization apply;
invalid answers leave the question pending. Use a new message ID for a corrected
answer. A continuation resumes the existing run without starting another turn.
Repeating an accepted answer ID returns the current task and never answers a
later question. These IDs survive completion and Gateway restarts with the task.

Native credential requests report `TASK_STATE_AUTH_REQUIRED`. Supply credentials
through the trusted OpenClaw dialog identified by the status message; A2A text
cannot resolve credential questions. Once the operator resolves the request, the
same task continues. Credential values are not included in the A2A result. Native
foreground command approvals on Gateway and Node hosts also report
`TASK_STATE_AUTH_REQUIRED`. Resolve the approval in OpenClaw's operator approval
inbox; an A2A reply cannot approve a command. Approval or denial resumes the same
run, whose tool result determines the final response. Multiple pending approvals
keep the task interrupted until all have been resolved.

`CancelTask` (also `tasks/cancel`) requests a stop through the task's native run
signal. It returns `TASK_STATE_CANCELED` after the active dispatch or queued input
has stopped and the result has been stored. Repeating the original message ID
returns that task without executing it again.

A foreign peer receives `-32001`. Terminal tasks and work whose independent stop
handle has been retired receive `-32002` (`TaskNotCancelableError`). This includes
messages already steered into another run and work handed off to a retained
completion owner. If stopping takes more than ten seconds, the call also returns
`-32002`; use `GetTask` to observe the eventual outcome. A stop request does not
undo tool effects that have already occurred.

## Configure outbound peers

Add a peer URL when OpenClaw should send messages to another A2A agent. Set `outboundToken` when the remote agent requires its own bearer token:

```json5
{
  channels: {
    a2a: {
      enabled: true,
      peers: {
        hermes: {
          token: "${A2A_HERMES_TOKEN}",
          url: "https://hermes.example.com/a2a/v1",
          outboundToken: "${A2A_HERMES_OUTBOUND_TOKEN}",
        },
      },
    },
  },
}
```

Address outbound messages to `a2a:hermes`. The plugin sends `SendMessage` directly to the configured URL without performing Agent Card discovery. Outbound messages reuse a stable conversation context per peer. A peer without a configured `url` cannot receive outbound messages.

The shared `message` tool supports `send` and `read` for configured outbound peers.
`send` follows an accepted remote task for up to 30 seconds, using `GetTask` at
2.5-second intervals while it remains submitted or working. Its result includes
`messageId` (the remote task ID) and `a2a.task`, including status messages and
artifacts. A direct Message response is returned as `a2a.message`.

`ok: true` confirms delivery to the peer. Check `a2a.outcome` separately: it can
be `completed`, `failed`, `canceled`, `rejected`, `input_required`, `auth_required`,
or `pending`. A remote execution failure does not turn an accepted delivery into
a retryable send failure. If tracking times out, is canceled, or fails, the result
retains the task and returns `tracking: "interrupted"` with a `nextAction` for
reading it. Do not send the same task again to obtain its result.

For `input_required`, `nextAction` identifies a `send` with `replyTo` set to the
remote task ID. Add the answer as `message` and use the same configured peer.
The plugin sends that ID as A2A `message.taskId` and requires the response to
identify the same task. For `auth_required`, resolve authentication through the
remote agent's trusted surface, then use the returned `read` action.

Use `message` with `action: "read"`, `channel: "a2a"`, `target: "hermes"`, and
`messageId: "<remote-task-id>"` to resume checking a task under the shared message
read permissions and a prior accepted send from the exact originating agent,
session key, and session incarnation. The Gateway supplies that identity; model
parameters and a task ID alone cannot grant access. Receipts also bind the account,
peer name, configured endpoint, and outbound credential. Changing any of these
requires a new authorized send, not reuse of an old task ID.

Receipts are process-local, expire after 24 hours, retain at most 500 tasks, and
are cleared when the A2A account stops. Reads and `replyTo` continuations require
a receipt before peer I/O. Reads verify both the returned task ID and context ID,
request no history, and limit JSON responses to 1 MiB. Task-ID reassignment to a
different source revokes the old receipt and withholds the task contents from the new source.

Admission happens once per read. Expiry during an admitted request does not discard
its response or replace its transport error; the next read must be admitted again.
Channel shutdown or task replacement still cancels pending reads, including those
whose receipts have already expired. Session reset starts a new incarnation and
cannot reuse old receipts.

An explicit operator `openclaw message read` can reconcile a configured peer's task
without a session receipt. This is a separate operator authority path; delegated
model calls cannot select it. Operator/CLI sends and ordinary channel deliveries
retain acceptance metadata and do not automatically poll or grant model receipts.
Receiptless continuations are refused. Queue recovery does not restore a live source
identity. After restart or lost receipts, ask an operator to reconcile; do not resend
accepted work merely to recover its output.

Repeated send responses are scoped to the attested source incarnation; the same
idempotency key cannot replay another session's result. An identical send retry in
the same source can replay its confirmed response without another provider request.

Model sends use Core delivery, including `message_sending` policy, and project the
A2A result only after confirmed delivery. A send accepted by the peer but lacking a
safe receipt retains its confirmed delivery and task ID, but returns
`tracking: "unavailable"` without task contents. It must not be retried automatically.

Agent replies, including queued followups, deliver only terminal reply content to A2A peers.
Host status notices, including metadata-only diagnostics, and run-failure messages are not
forwarded as new peer messages or task artifacts. A failed agent run instead marks its
originating task `TASK_STATE_FAILED` with the reason `Agent run failed`, including when the
run was queued. If collect mode combines requests, a failed run marks every originating
task failed. This does not change error reporting on human-facing channels.

## List tasks

`ListTasks` returns only tasks owned by the authenticated peer, including active
and retained terminal tasks. Optional filters are `contextId`, `status` (an A2A
`TASK_STATE_*` value), and `statusTimestampAfter` (RFC 3339, inclusive, preserving
fractional-second precision).
Results are ordered by most recent status timestamp, then task ID.

`pageSize` defaults to 50 and accepts 1–100. Pass `nextPageToken` back as
`pageToken` with the same peer and filters. The response includes `tasks`,
`nextPageToken`, `pageSize`, and `totalSize` before pagination. A page may contain
fewer tasks to stay below the HTTP response limit, including the JSON-RPC ID and
cursor. Invalid filters identify the affected field and expectation. A status change can move a task
between pages; restart enumeration when reconciling a changing task set.

Artifacts are omitted by default; set `includeArtifacts: true` to include retained
results. `historyLength` limits each history to its most recent messages; zero
omits the history property. This plugin currently does not retain full conversation
history in A2A tasks. Transient streaming previews are not listed. Existing task
retention limits apply, and terminal results remain listable after restart.

## Push notifications

The Agent Card advertises `pushNotifications: true`. Use the A2A 1.0 methods
`CreateTaskPushNotificationConfig`, `GetTaskPushNotificationConfig`,
`ListTaskPushNotificationConfigs`, and `DeleteTaskPushNotificationConfig`.
Create takes a flat object with `taskId`, `url`, and an optional `id`. Get and
Delete require `taskId` and `id`. List accepts `taskId`, `pageSize` (1–100,
default 50), and an opaque `pageToken`. Only the task's peer can manage its
configurations. Reusing an ID with changed settings is rejected; delete it first.

To subscribe during submission, set `configuration.taskPushNotificationConfig`
in SendMessage or SendStreamingMessage. An omitted ID becomes `initial` and
message retries reuse it. The configuration is saved before new agent work starts.

Callbacks receive an A2A StreamResponse containing `{ "task": ... }`. Changes
are coalesced to the latest task snapshot; transient token previews are excluded.
Optional `token` becomes `X-A2A-Notification-Token`. Optional `authentication`
accepts `scheme: "Bearer"` or `"Basic"` and preformatted `credentials`; those
credentials are used only for this callback. HTTPS is recommended for public
endpoints. Private destinations require the exact origin already configured in
that peer's URL. Redirects are rejected, and each delivery rechecks the address.

Configurations and successful-delivery fingerprints use native SQLite plugin
state. Configurations remain available while their task is retained, including
when active work lasts longer than 24 hours. They are removed after the task is
purged or the owning peer deletes them. An account accepts
500 configurations, at most four per task. Four deliveries can run concurrently.
Each changed snapshot gets at most five attempts with a ten-second request limit
and 1, 2, 4, and 8-second retry delays. Delivery failure is logged without callback
credentials or message content and does not change the task result. Delete stops
pending retries and waits for an in-flight request to stop. Repeated deletion
succeeds while the caller still owns the retained task.

After restart, undelivered current snapshots are retried. A crash between remote
acceptance and local acknowledgement can produce duplicates; recipients should
deduplicate using task ID and status timestamp. An unfinished task becomes the
existing recovery failure, and its notification is delivered without rerunning
agent work. These are bounded retries, not a permanent event archive.

## Files

File transfer is disabled by default. This Lab contract requires
`channels.a2a.allowRawFiles: true`. The Agent Card advertises file modes only when
that setting is enabled. Incoming files also require the native
`attachments.ttlHours` setting, an integer from 1 to 24 hours.

A file part contains canonical base64 in `raw`, with optional `filename` and
`mediaType`. Each part contains exactly one of `text`, `data`, `raw`, or `url`,
but new URL file parts are rejected even when raw files are enabled. There is no
URL download or hosted URL fallback. Empty files are allowed. File-only messages
are accepted; markers preserve attachment positions among text and data in the
native agent envelope. Question answers currently require text; send files in a
new task.

Limits are eight files, 128 KiB per decoded file, and 256 KiB combined per
message or reply. All incoming parts are validated before staging or callback
validation. Invalid files return JSON-RPC `-32602` before task creation or agent
work. The 1 MiB JSON request/response limit still includes base64 and metadata.

Incoming bytes use the native media store and channel-media envelope. Native
Gateway maintenance applies `attachments.ttlHours` to staged media; deletion is
periodic, not immediate at the expiration instant. This setting also affects
other staged attachments. It does not erase session transcripts or original
workspace files. Raw reply artifacts use existing peer-owned task storage:
24-hour retention, at most 500 retained tasks, and native storage quotas (1 MiB
per value and 8 MiB per namespace). They survive restart while retained. Storage
quota failures remain visible failures with retained recovery identity.

Reply files use the routed agent's native media roots. Outbound `message` media
uses the access granted by the tool runtime. Sources must be absolute local paths
or local `file:` URLs; remote URLs, network paths, and media directive aliases are
rejected before calling the media loader. Native access checks still apply.

Final and queued reply attachments become raw artifact parts with filename and
media type. If disabled, unavailable, disallowed, or over the count/byte limits,
the entire attachment group is omitted and an explicit text notice is appended;
reply text is preserved. Raw artifacts are also omitted if the serialized task
would exceed a conservative 768 KiB budget before the persistence/RPC wrappers.
Oversized text itself remains subject to existing task and response limits.
Outbound tool sends fail explicitly without sending a partial file group.

Existing historical hosted downloads retain their peer authentication, GET/HEAD,
no-cache headers, and old blob-store limits (24 hours, 500 files, 100 MiB). No new
blobs are published. Retention does not revoke bytes a peer already received.
These opt-in, size, and omission rules are provisional Lab decisions; upstream
maintainers have not accepted them as a public contract (issue #218614).

## Configuration reference

| Key                          | Type     | Default  | Description                                                                                      |
| ---------------------------- | -------- | -------- | ------------------------------------------------------------------------------------------------ |
| `enabled`                    | boolean  | -        | Enables or disables the A2A channel.                                                             |
| `allowRawFiles`              | boolean  | `false`  | Enables bounded raw file parts; incoming files also require `attachments.ttlHours` from 1 to 24. |
| `advertisedUrl`              | string   | request  | Public gateway origin used in the Agent Card.                                                    |
| `replyTimeoutMs`             | number   | `120000` | Maximum blocking reply wait; allowed range is `5000` to `600000` milliseconds.                   |
| `rateLimitPerMinute`         | number   | `30`     | Sliding-window request limit per peer; `0` disables the limit.                                   |
| `exposeAgents`               | string[] | all      | Agent IDs advertised as Agent Card skills.                                                       |
| `peers`                      | object   | `{}`     | Trusted peers keyed by lowercase names up to 64 characters.                                      |
| `peers.<name>.token`         | string   | required | Bearer token required when this peer sends requests to OpenClaw.                                 |
| `peers.<name>.url`           | string   | -        | Peer JSON-RPC endpoint for outbound messages.                                                    |
| `peers.<name>.outboundToken` | string   | -        | Bearer token OpenClaw sends to the configured peer URL.                                          |

Peer names must begin with a lowercase letter or number and can also contain periods, underscores, and hyphens.

## Session isolation

Each authenticated peer and A2A `contextId` pair gets its own agent session. A2A pins the most
isolated direct-message scope rather than inheriting `session.dmScope`, so remote peer content never
joins the operator's main session and one peer cannot read another peer's conversation history.

For agent bindings, use the configured peer name as the direct-peer ID, such as
`hermes`. A context-specific `hermes:<contextId>` binding takes precedence over that stable peer
binding, and the stable peer binding takes precedence over broader A2A account or channel routes.

## Security

Agent Card discovery is intentionally public: anyone who can reach the gateway can read the instance description and exposed agent IDs. Use `exposeAgents` to limit disclosure, and expose the gateway through HTTPS when it is reachable over an untrusted network.

Every JSON-RPC request requires a configured peer bearer token. There is no unauthenticated mode. Each authenticated peer is also the sender identity used for normal OpenClaw channel ingress policy. Use different high-entropy tokens for each peer, keep tokens out of source control, and rotate tokens by updating the gateway environment and restarting.

A2A peers send tasks, not user commands. Messages beginning with `/` are rejected with `TASK_STATE_REJECTED` and an explanation. Command-like text inside an ordinary task stays literal. It cannot change session settings or resolve approvals. This also applies when the peer sets the protocol message role to `ROLE_USER`: that field does not authenticate a human user.

Ordinary tasks retain the tools and permissions of their routed agent. Work requiring approval still needs an authorized operator's decision through a supported user channel or the Control UI. Existing integrations that sent slash commands over A2A must use plain-text tasks for agent work and an authorized user surface for commands. There is no peer command opt-in.

While an exec approval is pending, the original task stays working. After the operator decides, that same agent run receives the result and completes the task through its original reply path. An inbound peer does not need an outbound `url` to receive that completion through `GetTask`.

Requests are limited to 1 MiB, JSON-RPC batches to 30 entries, and serialized JSON-RPC responses to 1 MiB. Extracted message text is capped at 64 KiB and includes an explicit truncation marker when shortened. The default sliding-window limit is 30 requests per minute for each peer. Schema-invalid requests count toward that limit. Set `rateLimitPerMinute` to `0` only on a separately protected network. Rate-limited requests return a JSON-RPC error while keeping HTTP status 200.

Outbound destinations come only from operator-configured peer URLs. Inbound callers cannot supply a proxy target or redirect OpenClaw to another destination.

## A2A 1.0 limitations

The plugin supports text, file parts, and structured JSON data parts, which are appended as compact JSON text. Extended Agent Cards and multi-tenant routing are not supported.

Recognized unsupported methods return `-32004`; unknown method names return `-32601`.

A repeated `messageId` from the same authenticated peer returns the existing task and its current
state while that task is retained. It does not start another agent turn, even if the retry omits
`contextId`. Use a new `messageId` for new work. Replies are associated with the task that started
the turn, including when messages in one context finish out of order. A finished turn with no
reply text completes without an artifact; stopping the channel fails unfinished tasks.

Task identity, peer ownership, and message deduplication are persisted before the
first agent invocation. Concurrent repeats wait for that admission write and
share one task. Up to 500 unfinished tasks can be retained; reaching that limit
rejects new work without evicting an unfinished task. Active identities have no
time-based expiry.

Completed and other terminal tasks are persisted per account before they are
returned to peers. They survive Gateway restarts for up to 24 hours from their
original completion time, with a maximum of 500 retained entries in finish
order. Peer ownership and message deduplication survive with each retained task.

After a hard crash, an unfinished task keeps its ID and becomes
`TASK_STATE_FAILED`, with a status message explaining that its execution outcome
may be unknown. Active inference is not resumed. Repeating the original message
returns that failed task without executing tools again. Reconcile any external
effects before starting new work with a new message ID. A committed terminal
result takes precedence over a leftover active record. A graceful channel stop
also records unfinished tasks as failed.

A definite result-storage validation refusal (for example, a result exceeding
the plugin-state size limit) becomes a visible failed task. Its identity remains
durable even if the oversized result cannot be retained. Any completed artifact
remains available in memory until the process stops. Such an identity does not
expire before recovery has durably recorded its failed outcome.
An uncertain write acknowledgement is not replaced with a synthetic result,
because the original write may already have committed. Recovery reconciles the
durable records before admitting HTTP requests.

## Stream a task

`SendStreamingMessage` accepts the same message as `SendMessage` and returns
`text/event-stream`. `SubscribeToTask` takes `{ "id": "<task-id>" }` and reconnects
to an existing task owned by the authenticated peer. Each SSE `data` frame is a
JSON-RPC response containing a `StreamResponse`: an opening `task` snapshot,
followed by `artifactUpdate` and terminal `statusUpdate` events. Only the opening
event contains a full task. Slow readers receive the latest replacement artifact
and status rather than intermediate updates.

Answer previews replace the prior text (`append: false`); they are provisional,
bounded to 128 Ki UTF-16 code units, and never stored as completed answers.
Direct and queued runs expose native answer previews through their current
completion owner. Steered tasks receive new previews after joining the shared run;
earlier previews are not copied to the newly steered task. These previews retain
the existing send policy and completion routing.
Reasoning and host notices are excluded from answer previews.
When a run finishes without reply text or fails, a final empty replacement clears
any preview already sent to that subscriber; `GetTask` contains no preview artifact.

Disconnecting stops only the subscription. Reconnect with `SubscribeToTask`, or
retry `SendStreamingMessage` with the original `messageId`; neither starts new
work while the task is retained. Retrying `SendStreamingMessage` for a terminal
task returns one snapshot and closes. `SubscribeToTask` on a terminal task returns
`-32004` (`UnsupportedOperationError`); use `GetTask` to retrieve its result.
Only final results survive a Gateway restart.

Streams require a single JSON-RPC request with an `id`; streaming notifications
and batch entries cannot open subscriptions. Each account permits 64 concurrent
subscriptions, each lasting at most 120 seconds, with 1 MiB per-frame limits.
Slow readers receive the latest replacement update rather than an accumulated chunk queue.
The ordinary per-peer request limit applies. Reconnect after the stream closes
while the task is still working. No token-by-token replay log is retained.

## Related

- [Channels overview](/channels)
- [Channel routing](/channels/channel-routing)
- [Gateway security](/gateway/security)
- [Channel plugin SDK](/plugins/sdk-channel-plugins)
- [A2A plugin reference](/plugins/reference/a2a) — manifest, config, and tool reference for the plugin

Queued followups publish answer previews through their retained native delivery
owner after the queued run starts. A task waiting behind another run has no
preview from that earlier run. A message steered into an active run receives
subsequent previews from the shared run; earlier previews are not copied onto the
new task. Preview text stays transient until the native result completes.

The source receipt also binds the host-attested session lifecycle revision (including
`null` before the first reset). OpenClaw can preserve `sessionId` during reset; the
revision prevents old receipts and cached send results from crossing that boundary.
Only turns whose session owner supplied this revision receive a source receipt.
Direct or recovered execution paths without this attestation remain receiptless and
require explicit operator reconciliation. Model parameters cannot supply it.
