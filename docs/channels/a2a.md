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

The card advertises the gateway JSON-RPC endpoint, supported text input and output, and one skill for each exposed OpenClaw agent. Set `channels.a2a.exposeAgents` to an array of agent IDs to limit which agents appear. If unset or empty, all configured agents are advertised.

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

Include `message.contextId` on subsequent requests to continue the same conversation with a new task. Context IDs can contain letters, numbers, periods, underscores, colons, and hyphens, up to 128 characters.

Omit `message.taskId`; continuing an existing task is not supported. If supplied, unknown, expired, or other peers' task IDs return JSON-RPC error `-32001`, an owned task with a conflicting `message.contextId` returns `-32602`, and any other owned task returns `-32004`. None of these requests starts new work.

To return immediately while the agent continues working, add `"configuration": { "returnImmediately": true }` alongside `"message"` in `params`. The task reports `TASK_STATE_WORKING`. Requests that exceed `replyTimeoutMs` return the same working task and keep running.

If another turn is active in the same context, the new task waits behind it. Keep polling `GetTask` with the original task ID to get the reply. This also works while the agent waits for subagents.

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

`CancelTask` returns JSON-RPC error `-32004`. A running task cannot be stopped by a peer.

## Stream a task

Use `SendStreamingMessage` with the same parameters as `SendMessage` to receive
`text/event-stream`. The first JSON-RPC SSE event contains the accepted Task.
Native assistant previews then arrive as `artifactUpdate` events with a stable
`artifactId`, `append: false`, and cumulative replacement text. These are sanitized
preview snapshots from the running agent, including when its turn was queued;
they are not individual model tokens. Tool output, reasoning, and approval details
are not forwarded. A final artifact update and terminal status follow only after
the original Task's completion has been recorded.

Disconnecting only ends that subscription. Reconnect with `SubscribeToTask` and
`params: { "id": "<task-id>" }`, using the same peer credential. The first event is
the current complete Task snapshot; no inference is restarted. Intermediate
previews are transient and may be coalesced or lost across Gateway restart.
The final result follows the persistence and retention rules below.

Streaming requires a single JSON-RPC request with an `id`; batches and notifications
cannot stream. Each account permits 64 concurrent streams. A subscription closes
after two minutes, so subscribe to the original Task again if it is still working.
Slow readers retain only the latest Task snapshot while their socket drains.
Preview text is capped at 512 KiB; the existing final-result limits still apply.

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

Address outbound messages to `a2a:hermes`. OpenClaw sends `SendMessage` directly to the configured URL and keeps one conversation context per peer. A peer without a configured `url` cannot receive outbound messages.

Peers receive only the agent's final replies, not status notices or error details. A failed run marks its task `TASK_STATE_FAILED` with the reason `Agent run failed`.

## Configuration reference

| Key                          | Type     | Default  | Description                                                                    |
| ---------------------------- | -------- | -------- | ------------------------------------------------------------------------------ |
| `enabled`                    | boolean  | -        | Enables or disables the A2A channel.                                           |
| `advertisedUrl`              | string   | request  | Public gateway origin used in the Agent Card.                                  |
| `replyTimeoutMs`             | number   | `120000` | Maximum blocking reply wait; allowed range is `5000` to `600000` milliseconds. |
| `rateLimitPerMinute`         | number   | `30`     | Sliding-window request limit per peer; `0` disables the limit.                 |
| `exposeAgents`               | string[] | all      | Agent IDs advertised as Agent Card skills.                                     |
| `peers`                      | object   | `{}`     | Trusted peers keyed by lowercase names up to 64 characters.                    |
| `peers.<name>.token`         | string   | required | Bearer token required when this peer sends requests to OpenClaw.               |
| `peers.<name>.url`           | string   | -        | Peer JSON-RPC endpoint for outbound messages.                                  |
| `peers.<name>.outboundToken` | string   | -        | Bearer token OpenClaw sends to the configured peer URL.                        |

Peer names must begin with a lowercase letter or number and can also contain periods, underscores, and hyphens.

## Session isolation

Each peer and `contextId` pair gets its own agent session, regardless of `session.dmScope`. Remote peer content never joins your main session, and one peer cannot read another peer's conversation.

For agent bindings, use the configured peer name as the direct-peer ID, such as `hermes`. A context-specific `hermes:<contextId>` binding wins over the peer binding, which wins over broader A2A account or channel routes.

## Security

Agent Card discovery is intentionally public: anyone who can reach the gateway can read the instance description and exposed agent IDs. Use `exposeAgents` to limit disclosure, and expose the gateway through HTTPS when it is reachable over an untrusted network.

Every JSON-RPC request requires a configured peer bearer token. There is no unauthenticated mode. Use a different strong token for each peer and keep tokens out of source control. To rotate one, update the gateway environment and restart.

A2A peers send tasks, not user commands. Messages beginning with `/` are rejected with `TASK_STATE_REJECTED`. Peers cannot change session settings or resolve approvals, even with the message role `ROLE_USER`.

Each request authenticates when its work starts. Rotating a peer token changes access for new requests; it does not discard an admitted task or its response. Channel shutdown and native cancellation retain their normal lifecycle behavior.

Tasks run with the tools and permissions of their routed agent. Work that needs approval waits, as a working task, until an operator decides through a user channel or the Control UI.

| Limit                    | Value                                                                     |
| ------------------------ | ------------------------------------------------------------------------- |
| Request or response size | 1 MiB                                                                     |
| JSON-RPC batch           | 30 entries                                                                |
| Message text             | 64 KiB; longer text is shortened with a marker                            |
| Request rate             | 30 per minute per peer (`rateLimitPerMinute`), including invalid requests |

Set `rateLimitPerMinute` to `0` only on a separately protected network. Rate-limited requests return a JSON-RPC error with HTTP status 200.

Outbound messages go only to the peer URLs you configure. Inbound callers cannot redirect them.

## A2A 1.0 limitations

The plugin supports text messages and structured JSON data parts, which are added as JSON text. File URL and raw binary parts are ignored. Push notifications, task cancellation, task listing, extended Agent Cards, and multi-tenant routing are not supported.

Push notification methods return JSON-RPC error `-32003`. Other recognized unsupported methods return `-32004`; unknown method names return `-32601`.

A repeated `messageId` from the same peer returns the existing task while it is kept. Use a new `messageId` for new work.

Completed and other terminal tasks are persisted per account before they are returned to peers. They survive Gateway restarts for up to 24 hours from their original completion time, with a maximum of 500 retained entries in finish order. Peer ownership and message deduplication survive with each retained task. Active inference is not resumed after a restart; stopping the channel records unfinished tasks as failed.

Before dispatching a new task or returning it to a peer, the plugin persists its identity and message deduplication key. Pending records do not expire or evict one another; at 500 outstanding records per account, new admissions fail until records are settled. On restart, an unfinished record becomes a failed task with its original ID and an explicit warning that external effects may have occurred. Replaying its `messageId` returns that task while its recovered terminal result is retained. Inspect external effects before deciding to submit new work with a new message ID. This does not resume inference or guarantee exactly-once external effects, and cannot recover tasks already lost by an older Gateway.

A definite storage validation refusal (for example, a result exceeding the plugin-state size limit) becomes a visible failed task whose status explains that its outcome may be unknown after restart; any completed artifact remains available until the process stops or retention expires. Its pending record remains for recovery. An uncertain write acknowledgement is not replaced with a synthetic failure, because the original result may already have committed. Pending records are deleted only after a terminal result commits. If that cleanup fails, the known result remains available and an error is logged; a later restart retries cleanup or conservatively reports an unknown outcome if the terminal result has already expired. Such pending records continue to consume admission capacity.

## Related

- [Channels overview](/channels)
- [Channel routing](/channels/channel-routing)
- [Gateway security](/gateway/security)
- [Channel plugin SDK](/plugins/sdk-channel-plugins)
- [A2A plugin reference](/plugins/reference/a2a) — manifest, config, and tool reference for the plugin
