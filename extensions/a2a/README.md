# A2A

Connect OpenClaw to other agents using the Agent2Agent protocol. The plugin
publishes an Agent Card, receives authenticated tasks, and sends messages to
configured peers using A2A 1.0 JSON-RPC.

## Get started

Enable `channels.a2a`, set your public `advertisedUrl`, and configure a separate
bearer token for each trusted peer under `channels.a2a.peers`. Add a peer's URL
and outbound token when OpenClaw should initiate messages to it.

Agent Card discovery is public. Limit `channels.a2a.exposeAgents` if only selected
agents should be advertised.

Peers can submit text tasks, not operator slash commands. Streaming and
resubscription to active tasks are supported. Task cancellation waits for the
native run or queued input to stop. Tasks without an independent stop handle
return `TaskNotCancelableError`. Files are disabled by default. Set
`channels.a2a.allowRawFiles: true` for bounded raw parts: eight files, 128 KiB each,
256 KiB combined. Incoming files require native `attachments.ttlHours` from 1 to 24.
Replies and message-tool sends use permitted local files; new URL parts and URL
fallbacks are rejected. Unavailable reply attachments produce a visible omission
notice while preserving text. Raw artifacts inherit peer-owned task retention.
Peers can register authenticated push callbacks with durable configuration and
bounded retries, or include one when submitting a task. `ListTasks` provides
peer-isolated filtering and pagination over active and retained tasks.

Native questions interrupt their source task. Send an answer with the same task
ID and a stable new message ID to resume it. Credential requests require a trusted
OpenClaw dialog. Native foreground command approvals also use AUTH_REQUIRED and
resume only after the trusted operator resolves them. Outbound message actions expose remote questions and accept
`replyTo` with the remote task ID for continuation.

See the [A2A guide](https://docs.openclaw.ai/channels/a2a) for configuration,
authentication, and task polling.
