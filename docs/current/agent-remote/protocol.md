# Agent Remote Protocol — Strict Public Remote Contract

## Role

`@orchardworks/agent-remote-protocol` defines the versioned public messages exchanged by a Remote client and Relay; it is neither a Provider-native event model nor the Relay's internal manager bus (`packages/agent-remote-protocol/src/messages.ts:150-176`, `packages/agent-session-runtime/src/agent-manager-events.ts:14-39`).

## Boundary

The package owns `protocolVersion`, strict runtime schemas, client/server message unions, Agent Snapshot, Timeline page, interactions, and resources (`packages/agent-remote-protocol/src/version.ts:3-10`, `packages/agent-remote-protocol/src/messages.ts:22-176`).

Independently versioned Agent and Remote Host uplink envelopes carry registration, request correlation, and virtual browser streams between a plugin and the standalone Node broker. Public protocol JSON stays an opaque string inside either transport envelope; the uplink does not redefine or normalize public content (`packages/agent-remote-protocol/src/uplink.ts:5-40`, `packages/agent-remote-protocol/src/remote-host-uplink.ts:18-40`).

## Collaborators

| Module | Direction | Responsibility |
| --- | --- | --- |
| Provider SDK | Provider SDK → Protocol | Supplies TypeScript values that Relay translates before they cross the public boundary. |
| Relay | Relay → Protocol | Decodes client input and encodes only the declared ServerMessage union. |
| Web | Protocol → Web | Supplies the sole values that the headless replica and React DOM client reduce. |

## Internal Architecture

```mermaid
flowchart LR
  version["Protocol version"] --> schemas["Strict runtime schemas"]
  schemas --> client["ClientMessage union"]
  schemas --> server["ServerMessage union"]
  snapshot["Agent Snapshot"] --> server
  history["Timeline page"] --> server
  interaction["Interaction messages"] --> server
  resource["Resource messages"] --> server
```

The public union is an explicit composition of independently strict schemas, so a Relay cannot expose an internal `AgentManagerEvent` merely because it has a related shape (`packages/agent-remote-protocol/src/messages.ts:150-176`).

## Key Flows

```mermaid
flowchart LR
  connect["WebSocket opens"] --> negotiate["Negotiate protocol version"]
  negotiate --> snapshot["Receive Agent Snapshot"]
  snapshot --> subscribe["Subscribe to selected Timeline"]
  subscribe --> acknowledged["Receive subscription acknowledgement"]
  acknowledged --> page["Fetch tail or after cursor"]
  page --> live["Reduce public live stream"]
  live --> gap{"Gap or replacement?"}
  gap -->|"yes"| page
  gap -->|"no"| render["Render replica state"]
```

The wire requires negotiation before an attached session sends its Snapshot, and it serializes Timeline subscription acknowledgement before queued Timeline delivery (`packages/agent-session-runtime/src/session-wire.ts:74-109`, `packages/agent-session-runtime/src/session-wire.ts:142-153`).

## Invariants

- Protocol negotiation requires exactly version `1.5.0`; planning controls and completed interaction history belong to this public contract rather than an implicit fallback (`packages/agent-remote-protocol/src/version.ts:3-6`, `packages/agent-remote-protocol/src/messages.ts:74-82`, `packages/agent-remote-protocol/src/timeline.ts:54`).
- Planning is an optional capability with an explicit creation preference and authoritative runtime state; clients cannot infer planning support or activity from permission settings or a command acknowledgement (`packages/agent-remote-protocol/src/snapshot.ts:19-55`, `packages/agent-remote-protocol/src/messages.ts:71-87`, `packages/agent-remote-protocol/src/messages.ts:124-135`).
- **Additive fields.** A page reads the Relay's session channel frames (`decodeSessionChannelServerMessage`) tolerantly: a field the frame's schema does not name, at any level, is accepted and dropped before the page sees the frame, so a Relay that adds an optional field never fails a page still open on an older build. Every named field keeps its rules (type, bounds, required), a committed succession is still read strictly (its replay is checked whole, so a field it does not name is a forgery), the Relay checks the records it keeps strictly (`decodeSessionChannelServerMessageStrictly`), and a new kind of frame is still refused: it reaches only channels that asked for it. Pages built before this rule (up to Controller 0.3.56) read closed objects, so a field the Relay adds to a frame they already receive goes only to channels that ask for it by a query value, as `states=2` adds the facts and `reads=2` adds the owner's marks as unread (`markedUnread`); `reads=1` carries positions alone (`packages/agent-remote-protocol/src/tolerant-read.ts`, `codec.ts`; `agent-relay-core/src/gateway.ts` `publishReads`). Contract tests: protocol `session-reads.test.ts` (a 0.3.56 reader frozen in `testing/old-readers.ts` refuses a mark; the current reader drops a later Relay's fields at every level and keeps the named fields' rules), `session-channel.test.ts` (titles and groups); relay-core `gateway-session-reads.test.ts` (every frame a `reads=1` channel receives passes the 0.3.56 reader, and a change of mark alone sends it none).
- **Enumerated values.** Every closed set of strings in a frame that a page, the Relay or a Controller reads declares a fallback, one of its own values, with the one schema helper `withFallback` (`tolerant-read.ts`); there is no per-set rule. Every reader of a wire frame (`decodeSessionChannelServerMessage`, `decodeServerMessage`, `decodeSessionChannelClientMessage`, `decodeClientMessage` and the other `codec.ts` decoders, `decodeRemoteHostUplinkMessage`, `decodeUplinkMessage`) takes any non-empty string there, of any length, and reads a value the set does not name as the fallback: a sender that adds a value never fails a reader built before it, the frame is never refused for it, and no connection closes or reopens over it. Only the value is replaced, and what was read must satisfy the schema; a value is unknown only when no variant of the enclosing union names it for that field (one another variant names, such as an `allow` without its scope, is a wrong frame and is refused); everything else in the frame keeps its rules, an object stays closed at the Relay and a Controller (only a page reads past unknown fields, "Additive fields"), a union reads through the variant that replaces fewest values, two unknown values of a set of distinct values read as one, and rules that tie fields together apply to what was read. A fallback exists so a reader never breaks; it never widens what happens, and for actions and permissions it fails closed. A set of things to do (`actionSet`: a request method, a session control action, a runtime command, a goal operation or a goal action) falls back to `unsupported` (`UNSUPPORTED`), which only a reader produces and every reader refuses: a Controller answers an `rpc_request` with an unknown method `405 unsupported_method` and runs nothing, a control request with an unknown action gets `unsupported_action` and control does not move, an unknown runtime command does nothing, the Relay refuses an unknown goal operation and the goal stays, and a page offers no button for an unknown goal action. A grant whose terms the reader does not know is refused, never narrowed (`refuseWhenUnknown`): a tool or permission approval with an unknown scope reaches the provider as a denial, a tool denial saying why (`UNKNOWN_SCOPE_DENIAL`); a response in a session's history reads as it was sent. An intent among choices reads as its most cautious choice (a plan action `reject`, a form or external action `decline`, a delivery `next_turn` or `queue`, a pairing purpose `host-only`). A fallback never makes a thing look safer or more finished than it is: an unknown state reads as its neutral or unknown value (a session state and an agent status `idle`, a compaction, outbox or detection status `unknown`, an input disposition `unknown`, which leaves the message waiting for its echo, a connection `unavailable`), and a permission's unknown resource or access reads `unknown`, which the page says plainly and offers no Allow for, a kind as its general value (`other`, `command`, `note`); the declarations in the schema files are the list. A value of any length the reader does not know is read as the fallback, and nothing of it is kept or shown. The bodies of HTTP requests and responses (and of `rpc_request` and `rpc_response`) are input their handlers validate strictly against their own schemas and refuse with an error; they are not frames, and this rule does not apply to them. Senders stay strict: every encoder refuses a value its set does not name, and the Relay checks the records it keeps strictly (`decodeSessionChannelServerMessageStrictly`). A committed succession's receipt is evidence checked by meaning: its phase must read `committed` and it holds no `resumePhase`, so another value there refuses the frame for what it says. A new value still travels only where it was asked for when readers built before this rule exist: pages up to Controller 0.3.58 read the four session states closed, so the `background` state (conversation-column V28) goes only to a channel that asks with `background=1`, and another channel gets the state it falls back to; the Relay acknowledges `sessionStates: 3` only to a Controller that asked with `sessionBackground=1`, and a Controller that did not hear 3 reports `background` as `idle`; an activity observer gets `agent_activity.backgroundTasks` only when its `negotiate` asked (`backgroundTasks: true`), a flag the Relay answers itself and removes before a Controller behind it sees it. Contract tests: protocol `enumerated-values.test.ts` walks every closed set of every frame each reader reads (`testing/wire-enums.ts`), fails on a set without a fallback, and checks that each known value stays, and that an unknown value of 26 and of 1,000 characters is accepted and read as the fallback; it also holds the shared fixture `fixtures/agent-activity-background.v1.json` (which the Relay's journal stream and the Controller's session wire produce and the page's activity client reads; its invalid counts are refused), the strict reader's refusal, and the 0.3.58 and 0.3.56 readers frozen in `testing/old-readers.ts`, which refuse `background` and `backgroundTasks`. Over real transports: agent-client `session-channel-transport.test.ts` (a page's channel reads an unknown session state and outbox status as `idle` and `unknown` and stays open), relay-core `gateway-session-states.test.ts` (a Controller's unknown state, short or long, reaches pages as `idle` and neither connection closes; every frame a channel without `background=1` receives passes the 0.3.58 reader; `sessionStates: 3` only when asked), agent-session-runtime `remote-host-uplink-client.test.ts` (a Relay's unknown request method is answered `405 unsupported_method`, nothing runs, and the Controller neither drops nor registers again; a Relay that acknowledged 2 hears `idle`), `journal-session-stream.test.ts` (an observer that did not ask gets frames the 0.3.56 reader accepts), `session-wire.test.ts`. Components: `components/wire-enumerated-values.md`.
- `AgentSnapshot` contains current Agent state and pending interactions, not Timeline entries (`packages/agent-remote-protocol/src/snapshot.ts:47-72`).
- **Item keys.** `negotiate` may carry `itemKeys: true`; a Relay that serves the session from a journal echoes it in `negotiated`, and then every `timeline_page` entry and every `timeline` event of an `agent_stream` frame carries `itemKey` (1 to 4096 characters), the key of its item for the life of the session. A client identifies a row by it across epochs. The Relay removes the flag before a Controller sees it, because Controllers built before it decode `negotiate` strictly; a Controller-answered stream never echoes it, and its entries carry no keys. Without the flag a journal-served stream sends the frames it always sent.
- Timeline recovery uses `timeline_page` with an epoch and cursors; a stale or forward cursor is represented explicitly rather than inferred from Snapshot (`packages/agent-remote-protocol/src/history.ts:13-48`, `packages/agent-timeline/src/timeline-projector.ts:50-88`).
- Interaction requests and responses have closed, kind-specific structures (`packages/agent-remote-protocol/src/interactions.ts:22-134`).
- Every mutating public request carries a UUID `operationId` that identifies user intent independently of the transport `requestId`. Interaction responses retain the native interaction `requestId` and use a separate `submissionId` for the current response envelope (`packages/agent-remote-protocol/src/messages.ts`, `packages/agent-remote-protocol/src/commands.ts`, `packages/agent-remote-protocol/src/interactions.ts`, `packages/agent-remote-protocol/src/operations.ts`).

Operation settlement is owned by the Relay service and shared by standalone WebSocket/session-channel, plugin uplink, Controller Host, and DSH entry points. The Host supplies the same cache used for native creation and rename. Closing a browser or reconnecting an uplink does not replace this service or cancel admitted native work. Service shutdown drains the cache once; replacing the service starts a new guarantee scope.

Trusted integration state supplies the authority scope and native target. Public binding IDs and transport request IDs are not deduplication identities. An operation ID reuses its retained outcome only for the same scope, kind, native target and canonical parameters; changed intent returns `operation_conflict`. Ephemeral sessions without a native identity receive a service-owned incarnation identity, distinct after replacement. Current authorization and control are checked before cache lookup, including completed receipts. A writable session wire without a runtime settlement executor rejects mutations.

The bounded in-memory cache never evicts in-flight work; terminal outcomes expire after the retention interval. Capacity exhaustion rejects before dispatch. Validation failures are retained rejections. Only `AgentOperationRejectedError` explicitly supplied by a native adapter proves that a dispatch was rejected without side effects. Generic post-dispatch failures remain `operation_outcome_unknown`; `native_file_limit` retains its diagnostic code with the same uncertain semantics. Lifecycle hooks may reject admission, retain resources and mark uncertainty, but do not override settlement or replay native work.

- Plan rejection may carry feedback; approval responses cannot carry rejection feedback, and completed interaction rows retain the typed request and response for Timeline recovery (`packages/agent-remote-protocol/src/interactions.ts:87-109`, `packages/agent-remote-protocol/src/timeline.ts:54`).
- Public resource bindings expose a visible locator, resource ID, and lifecycle state; Provider read identities are absent from the schema (`packages/agent-remote-protocol/src/resources.ts:22-30`).
- `resource_range_request { locator, sourceLocator?, offset, length }` reads part of an audio or video file on the Host (at most 4 MiB of a file of at most 512 MiB), authorized as local resolution is and only for the Host owner; `resource_range_response` carries `{ mediaType, byteLength, version, offset, contentBase64 }` or `unavailable`. The replica keeps none of it: a player streams through it (`packages/agent-remote-protocol/src/resources.ts`, `docs/current/agent-remote/components/message-links.md`).
- `resource_resolve_request` and `resource_range_request` read a Host file only inside a folder of the session's conversation on that Host; outside them the answer is `unavailable` with `code: 'outside_conversation'`, a place the Host never shares is `code: 'never_shared'`, and a path inside them with no file is `code: 'missing'` (`ResourceUnavailableCode`, an unknown code reads as `other`). `resource_resolve_request { allowFolder: true }`, sent only by the Host owner, makes the Host remember the folder that holds the file for that conversation and read it again, unless its file policy refuses the folder (message-links L12 to L14).
- Available resource metadata and byte responses can carry `imageDimensions` with positive integer `width` and `height`. Local resource resolution returns optional `state` metadata without content bytes, allowing an authenticated client to reserve image space before requesting the payload (`packages/agent-remote-protocol/src/resources.ts`).
- Uplink envelopes reject undeclared fields, unsupported transport versions, invalid response statuses, and invalid stream-close values without parsing their nested public JSON. Remote Host catalog reads, including a current native-session summary, carry neither a binding target nor a request body; content reads and mutations retain their binding target (`packages/agent-remote-protocol/src/uplink.ts:42-69`, `packages/agent-remote-protocol/src/remote-host-uplink.ts:59-73`).
- Remote Host uplink version 2 accepts either the legacy single DSH registration or a nonempty unique Provider descriptor list. The broker catalog reports every descriptor under its Host and retains `providerId` only for single-Provider compatibility. Create and attach controls carry the selected `providerId`; native child attachment uses its distinct route. Public session protocol stays at `1.5.0` (`packages/agent-remote-protocol/src/remote-host-uplink.ts`, `packages/agent-relay-node/src/remote-host-broker.ts`).
- Every uplink version 2 `registered` message includes `heartbeat: { intervalMs, timeoutMs }`. Both values are positive integers bounded at 600,000 milliseconds, with `timeoutMs < intervalMs`. Relay `heartbeat` and Controller `heartbeat_ack` frames carry the same nonempty nonce of at most 128 characters. These frames remain outside the public session protocol (`packages/agent-remote-protocol/src/remote-host-uplink.ts`).

## Non-Goals

- The package does not interpret Provider-native values or own Relay-internal manager events; those values enter only through Relay mapping into the declared public message union (`packages/agent-remote-protocol/src/messages.ts:150-176`, `packages/agent-session-runtime/src/session-wire.ts:208-311`).

## See also

- [Agent Remote](README.md) — the area boundary that composes this public contract.
- [Relay](relay.md) — the owner that maps internal manager events to this wire.
- [Web](web.md) — the public-wire consumer.

## Implementation Anchors

- `packages/agent-remote-protocol/src/messages.ts:22-176`
- `packages/agent-remote-protocol/src/snapshot.ts:47-72`
- `packages/agent-remote-protocol/src/history.ts:13-48`
- `packages/agent-remote-protocol/src/interactions.ts:22-134`
- `packages/agent-remote-protocol/src/resources.ts:22-94`
- `packages/agent-remote-protocol/src/uplink.ts:5-69`
- `packages/agent-remote-protocol/src/remote-host-uplink.ts:18-76`

Generic tool details may carry one inline `sessionReference` or a list of `sessionReferences`, each containing a native session ID and display title. These are navigation identities, not URLs or attachment permissions; clients resolve them within the current Host, Provider, and native session family. Multi-target references are available on running items as well as completed items and history.

## Tool results

Protocol `1.2.0` adds optional `tool_call.result`. A result contains ordered text or JSON content blocks, optional `exitCode` and `durationMs`, and an explicit `truncated` flag. Text may identify `stdout`, `stderr`, or combined output; absent stream metadata stays unspecified. Missing results mean the Provider supplied no result, while an empty content array explicitly represents an available result with no body. Results are complete snapshots attached to the existing `callId`, not append-only output chunks. Relay and client lifecycle projection replace the result along with the call state, and history/replay use the same representation (`packages/agent-provider-sdk/src/tool-result.ts`, `packages/agent-remote-protocol/src/tool-result.ts`, `packages/agent-timeline/src/timeline-projector.ts`).

Adapters bound result bodies to 65,536 characters across at most 128 blocks. Oversized JSON becomes a text preview and marks the result truncated. This preview does not expose a full-result download endpoint. Protocol negotiation remains exact: clients and Hosts using earlier protocol versions must update together with the Relay; transport uplink versions are unchanged.

## Typed interaction capabilities

Protocol `1.3.0` adds `form`, `permission_approval`, and `external_action`. Forms carry typed fields and stable field IDs; permission requests carry the exact resources and allowed durations; external actions separate opening an HTTP(S) link from explicitly confirming completion. Tool approvals can declare native cancellation and named policy choices. Capability flags are optional and absent flags mean unsupported (`packages/agent-remote-protocol/src/interactions.ts`, `packages/agent-remote-protocol/src/snapshot.ts`).

Sensitive question answers and form fields travel to the Provider only in the response command. Completed events and history carry `redacted` or `redactedFields` markers instead of those values. Sensitive field defaults are removed from public requests. Historical redaction markers are not valid new responses. Form `required` means property presence; nonempty strings and arrays require explicit minimum constraints. SDK request-aware validation additionally enforces choices, required values, form constraints, and exact permission scopes; structural wire decoding alone cannot authorize a response (`packages/agent-provider-sdk/src/interactions.ts`, `packages/agent-session-runtime/src/agent-manager.ts`). All endpoints must upgrade together because negotiation remains exact; uplink envelope versions do not change.

## Session settings

Protocol `1.7.0` adds optional `settingChanges` to Agent Snapshot and Agent Update. The existing `sessionSettings` capability, opaque choices in `runtimeInfo.settings`, and `set_session_setting { requestId, operationId, agentId, settingId, value }` remain. `command_acknowledged` now confirms that a setting intent was accepted, not that native application finished. A duplicate operation returns the same acceptance without submitting another native mutation.

Each change retains its accepted `category` and `label` even if a new model removes that setting from the native catalog. It carries `settingId`, `requestId`, `targetValue`, `confirmedValue`, `requestedAt`, `deadlineAt`, and `status` (`pending`, `failed`, or `timed_out`), with optional `message` and `code`. Native runtime settings remain authoritative. A matching native selection removes the pending change. Accepted changes are independent of conversation activity: the public layer permits them during work, while adapters decide when native application is possible without interrupting a turn or resolving an approval.

The relay gives each intent 30 seconds for submission and confirmation. A model setting explicitly deferred by the provider during a running or waiting turn has no submitted effect. It remains pending with code `waiting_for_idle` and its original `deadlineAt` suspended while the turn is busy. On leaving that state the relay clears the code, publishes a fresh 30-second deadline and retries the latest target. A submitted change never enters this wait. Native rejection ends Pending immediately; expiry ends it even if a native call or readback is hung. Fresh readback is attempted, with the last confirmed value available as fallback. Each readback has a five-second deadline so a hung getter cannot block later reads; results from superseded reads are ignored. Neither an unknown mutation nor a native queued mutation is resubmitted automatically. The SDK result `deferred` means nothing was submitted and permits another attempt when native readiness changes; `pending` means native acceptance without confirmation. New intents supersede earlier intents for the same setting. Old completion cannot settle the newer intent; late native state still updates confirmed values.

Snapshots and updates share these outcomes across pages and reconnects. The renderer displays pending targets in amber, then restores normal text for the actual or last confirmed value. Terminal outcomes remain in the relevant panel; an unread dot clears when that panel is opened. Read markers are local presentation state. No timeout toast or automatic retry is generated. Settings default choices describe native selection semantics, not an inferred effective model or effort.

All strict-schema public participants must upgrade together to `1.8.0`. Independent uplink envelope versions stay unchanged (`packages/agent-remote-protocol/src/session-settings.ts`, `packages/agent-session-runtime/src/session-setting-changes.ts`).

## Provider commands

The same unshipped `1.5.0` contract adds optional `commands` capability and Provider-owned descriptors containing opaque `id`, slash-free `name`, `description`, `kind` (`command`, `skill`, or `prompt`), and optional `inputHint`, `shortDescription`, and `documentation` resource binding. Names and IDs are unique within a directory. Native operation names and payloads remain private to adapters (`packages/agent-remote-protocol/src/commands.ts`, `packages/agent-provider-sdk/src/commands.ts`).

| Request | Matching reply | Payload |
| --- | --- | --- |
| `list_commands` | `command_list` | Request: `requestId`, `agentId`. Reply: the same IDs and `commands`. |
| `execute_command` | `command_result` | Request: `requestId`, `operationId`, `agentId`, `commandId`, `args`. Reply: `requestId`, `agentId`, and `result`. |

Each pair has one correlated reply and no additional `command_acknowledged`. Native failures use the existing error response. `result` contains optional `text`; an empty result can mean a native menu was opened and does not assert completion of its remaining interactions. Existing `question` and `form` requests, interaction responses, and resolved events carry subsequent selections. No public message type is added per menu level. Session-setting toolbar writes still use their existing acknowledgement and confirmed runtime state. Exact version negotiation and independent uplink envelope versions remain unchanged (`packages/agent-remote-protocol/src/messages.ts`, `packages/agent-session-runtime/src/session-wire.ts`).

## Message delivery

The send contract accepts optional `delivery: "immediate" | "next_turn"` on `send_message`. Omission means immediate input: the Provider starts idle work or steers active work using its native state. `next_turn` explicitly requests the native follow-up queue and requires optional `queueMessage` capability. Both use the existing `send_message` acknowledgement, which confirms native acceptance rather than message consumption or turn completion. Strict `steer` remains available to automation. No Remote-owned message queue or new message type is introduced (`packages/agent-provider-sdk/src/provider.ts`, `packages/agent-remote-protocol/src/messages.ts`, `packages/agent-remote-protocol/src/snapshot.ts`).

Command documentation reuses `ResourceBinding` and `resource_request` / `resource_response`; the command directory does not inline Markdown or native metadata. An unrequested documentation binding is pending. The Relay resolves Provider-owned locators to session-bound resource IDs and materializes documentation on demand. Skill tags and the open detail panel are local client state and introduce no wire operation.


## Active turn reconciliation

The unshipped `1.5.0` `runtime_updated` event accepts optional `activeTurnId: string | null` as authoritative turn reconciliation. Omission leaves the previous active turn unchanged; `null` clears it; a different nonempty ID replaces it using the event timestamp as its first observed start. Repeating the same ID preserves its known start timestamp. This field belongs to the event rather than `runtimeInfo` and does not assert completion, failure, or cancellation. Snapshot `activeTurn` remains the resulting public state. Strict-schema participants must update together (`packages/agent-provider-sdk/src/observation.ts`, `packages/agent-remote-protocol/src/envelope.ts`, `packages/agent-session-runtime/src/agent-manager.ts`).

## Native child relationships

The unshipped `1.5.0` contract includes optional `runtimeInfo.childSessions`, a direct-child relationship summary carried by the existing runtime event and Snapshot. Each entry identifies a native child with title, optional role/task description, stable creation or first-discovery time, an optional `updatedAt` (when the child last did something, as far as its provider knows), native status, and observation mode. A provider reports a child's status from the child's own record: a Claude background subagent stays `running` after the Agent call and the parent turn that started it, until its transcript or task notification says it ended. Optional `activeRun` identifies the current child turn by `id` and ISO `startedAt`. Only live running children contribute to activity. Bot presence can include `nativeRuns`, a sample of up to 50 opaque child-turn keys and elapsed milliseconds. Omission gives no new evidence. An empty sample withdraws pending notices. Older strict readers require a coordinated upgrade for the new fields. Optional `parentTurnId` and `parentCallId` preserve creation provenance; subsequent send/wait activity does not change it. Missing provenance is not inferred from adjacent assistant text. The SDK and public strict schema share this shape (`packages/agent-provider-sdk/src/observation.ts`, `packages/agent-remote-protocol/src/snapshot.ts`).

Optional `runtimeInfo.backgroundTasks` lists the work a session's CLI runs beside its turns, provider-neutral: each task has an `id`, a `kind` (`command`, `monitor`, `workflow`, `scheduled`, `other`), a `title` (the command line or the CLI's description, at most 1,000 characters), `startedAt`, a `status` (`running`, `completed`, `failed`, `stopped`) and `endedAt` once it ended. A runtime lists what runs now and what ended since it started, at most 50, running first. Native subagents are `childSessions`, never background tasks. The adapter reads them from the CLI's own events (Claude Code's `background_tasks_changed` level set, its task bookends and the Stop hook's session crons); a provider that reports none omits the field. The page draws them as one line above the composer (`components/conversation-column.md` V22). Fixture: `packages/agent-remote-protocol/src/fixtures/background-tasks.v1.json`, read by the protocol and the client tests.

Child metadata does not contain nested transcripts, native control parameters, or a second interaction protocol. An opened child uses normal Agent identity, Snapshot, Timeline, resources, interactions, and commands. Runtime updates refresh the Relay's capability snapshot from the attached native session, so changed native input permissions propagate through `agent_update` and reconnect snapshots. Parent relationship status does not replace the child's authoritative turn state.

## Activity-only observation

The current contract accepts optional `observation: "activity"` on the first `negotiate` message. This fixes the connection to read-only activity observation. The Host emits `negotiated` followed by `agent_activity { agentId, status, cursor?, backgroundTasks? }`, where `backgroundTasks` counts running background tasks and live running child sessions together (capped at 1000), present only when any runs and the `negotiate` asked for it (`backgroundTasks: true`): an `idle` status with it reads `background` (`sessionStateWithBackground`), as the shared session states do. Distinct status and count changes are immediate; canonical Timeline cursor advances with unchanged status are coalesced for up to 500 ms. Waiting input takes precedence over an active turn; terminal failed/closed states take precedence over both. Each reconnect starts with a fresh status and content boundary. No snapshot, timeline, interaction payload, resource content, or tool output is delivered on this connection. Content requests and commands are rejected with `activity_only`.

The activity cursor reuses the canonical Timeline epoch and sequence. It includes accepted message, reasoning, tool, communication, and other Timeline rows; connection and runtime metadata alone do not advance it. Provider source identity and revision deduplication, as well as older-history prepending, retain the existing Timeline rules. A replacement is published to activity observers immediately after the complete replacement batch is committed, using an internal Manager completion boundary. This baseline is never coalesced with subsequent live content. A new epoch establishes a new comparison baseline rather than proving unread content across incomparable histories. Clients without a cursor can still display activity but cannot infer new content from status changes. This uses the existing optional cursor field and does not change protocol schemas.

Normal negotiation remains unchanged. Opening a tracked session establishes the usual independent content subscription and history recovery. Tracking does not upgrade or reuse its status socket for content. Older strict-schema Hosts reject the optional negotiation field; clients surface an update-required error and never fall back to a full-content subscription. Relay uplink versions remain unchanged because they carry these public messages opaquely.

## Session channel liveness and stream capacity

A browser multiplexes its session and activity subscriptions over two session channels. Every subscription holds one Relay stream, and an account may hold at most 64 streams across all its browsers, devices and Hosts; a Host accepts at most 128. A subscription refused at either limit closes with code 4029 and a reason that says what frees a slot. Clients keep retrying it and show the reason instead of only reporting a reconnect; older clients treat the code as a retryable refusal.

A subscription refused because another native client holds the session (a terminal, or a CLI a killed Controller left) closes with code 4031 and the `native_session_owned` reason. Clients show the session as unavailable with the offer to take control, and check again every 2 seconds while the session is shown, without leaving that state, so the page is live again within 2 seconds of that client ending. Other refusals that retrying cannot help still close with 1008. Clients that do not know 4031 treat it as a retryable refusal.

Clients ping every 30 seconds while their page is visible and every minute while it is hidden, without requiring replies while hidden. The Relay closes a channel that has sent nothing for five minutes, which releases the streams of pages a browser froze or a device dropped without closing their connections. A page that resumes after that probes its channel and reconnects.

### Allocation by recent use

A client that opens its channel with `preemption=1` reports which subscriptions are in use, and the Relay answers with `preemption: 1` in `ready`. A subscription is in use while its page is visible and a view in the page's current Window shows it, or Track observes it. Conversations a page keeps open for other Windows are not in use. A `subscribe` frame for a subscription not in use carries `idleMs`, how long ago it was last in use; an `intent` frame reports changes as `{ active, subscriptionIds }`, and the Relay records the time an inactive report arrives. Clients send neither to a Relay whose `ready` lacks `preemption`.

When the account is at its limit, a subscription opens by closing the account's least recently used subscriptions first, with close code 4030. A subscription in use, or used at least as recently as the one opening, is never closed for it, and only subscriptions from channels that requested preemption are closed or close others. A subscription that cannot take a stream this way is refused with 4029. A client does not retry a subscription closed with 4030, or one refused with 4029 while not in use; it reconnects when the subscription is in use again, so two pages cannot keep taking streams from each other on their own. Clients that do not know 4030 treat it as a retryable refusal.

## Inline image input (1.5.0)

`capabilities.imageInput` advertises PNG/JPEG/WebP input limits: at most eight image
parts, 10 MiB per image, and 20 MiB of unique image bytes per message. Missing
capability means unsupported. The Host also requires configured durable input storage
before publishing this capability. Codex and Claude implement the optional SDK
`sendMessageContent`; other adapters keep their existing text contract.

`image_upload_begin`, `image_upload_chunk`, and `image_upload_finish` run only on an
authorized full-session stream. Each response is `image_upload_result`, correlated by
request ID and upload ID, with an accepted offset and, on completion, an immutable
attachment receipt. Chunks contain at most 32 KiB decoded bytes. Begin and repeated
identical chunks are idempotent, so a disconnected client resumes from the persisted
offset. MIME, structure, dimensions, byte length, and SHA-256 are verified by the Host.

The browser sends chunks in byte order with at most eight awaiting acknowledgement
per upload. Progress advances through contiguous validated receipts, and finish waits
for every chunk receipt. Failure or cancellation stops new chunks and settles the
in-flight window before retry; a new begin receipt determines the resume offset.
Images remain queued one at a time, without resizing or recompression.

`send_message` accepts exactly one of `text` or ordered `content: MessagePart[]`.
Image parts contain an opaque `attachmentId` and a display `label`; paths and arbitrary
URLs are not accepted. The Host resolves and pins owned images before invoking the
provider with managed local files. Complete content participates in operation
identity. Explicit pre-dispatch validation failures are rejected; an uncertain native
outcome retains the existing manual retry policy.

Uploads and receipts are scoped to the authenticated origin/installation and native
session. Unsubmitted images expire after 24 hours of inactivity; dispatched or
uncertain images remain pinned. Default quota is 1 GiB and can be changed with Host
`inputImages.quotaBytes`. Quota exhaustion fails explicitly instead of deleting
retained history. The input directory defaults under the Host state directory; the
standalone Lab uses `~/.agent-remote-control/lab-input-images` unless `imageDirectory`
is provided. Files and manifests survive Host restart. `input-image:<attachmentId>`
uses existing authorized resource resolution for outgoing previews.

Native user timeline items retain their display `text` and may include ordered
`UserMessagePart[]` with resource locators and SHA-256 identities. Public Remote
version 1.5.0 requires matching browser and Host releases; the Remote Host uplink
envelope remains version 2. This feature branch has not been deployed.


## Native session names

Favorites exposes **Rename session…** in a saved session's action menu; the main
Session View title opens the same action on double-click, including unsaved sessions.
This is a native metadata mutation, not a favorite-only alias. The initial provider is Codex:
`thread/name/set { threadId, name }` followed by metadata-only `thread/read` confirms
the persisted name. It does not resume, fork, or load conversation history. Native
session IDs, favorite IDs, folders, order, and tracking identities remain unchanged.

A Host advertises optional `sessionRename: true` on its provider registration.
The menu is hidden without that capability and disabled while the Host is offline.
The hosted endpoint `POST /v1/remote/hosts/:hostId/session/rename` accepts
`{ providerId, nativeSessionId, title, operationId }`. It requires existing
Host/session authorization and the Host's native workspace policy; a favorite is
not required and is not created by renaming. Names are trimmed, limited to 512
characters, and cannot contain control characters. The Host deduplicates retries by operation ID and intent. An uncertain
outcome is reconciled by reading the native title; it never blindly resends the
write while that intent is retained. Retrying a completed operation reads current
metadata instead of restoring an older cached name. The operation cache retains
intents for its existing ten-minute lifetime and is process-local.

The Host uplink carries this operation as `POST /remote/session/rename`, with a
JSON body and no Relay `sessionId`. The request-path schema permits this exact
endpoint; other session mutation paths and appended query/subpaths remain invalid.
Transport coverage verifies the rename response and subsequent heartbeat on the
same Host connection.

Only after native confirmation does the hosted service update matching favorites
by `(hostId, providerId, nativeSessionId)`, including other accounts' saved copies
that still have access. It also records the confirmed title independently of
favorites, retaining at most 16,384 recently changed identities. These titles and
the revision watermark survive Relay restarts; Host removal clears its titles.
Session-channel clients opt into title notifications with `titles=1`. The optional
`session_title_updated` frame carries `session: { hostId, providerId,
nativeSessionId, title, revision }`. Confirmed titles use a persisted monotonic
revision above existing Favorites revisions; legacy favorite-only titles retain
the recipient's Favorites revision. Accessible retained titles replay on reconnect,
and subsequent unchanged titles are suppressed. Clients discard duplicate or older
revisions per session across their content/activity channels. Favorites, open windows, and local Track labels update
without replacing the session or restarting its observation. Older clients do not
opt in and receive no new frame type. Deploy the server before upgraded Controllers;
the UI requires the new Controller capability before exposing the action.

## Shared session states

A Controller reports the state of its sessions to the Relay, which shares it with
every page of the account without opening session streams, so watching states
does not count against the account's stream limit. The Controller adds
`sessionStates=1` to its uplink URL; only then does the Relay acknowledge with
`sessionStates: 1` in `registered`, and only after that acknowledgement does the
Controller send `session_states`, so older Relays and Controllers never see the
new fields. A report carries `{ full, states, removed? }`, where each state is
`{ providerId, nativeSessionId, state, updatedAt? }` with `state` one of
`running`, `waiting`, `idle`, `failed` or `background`, and `updatedAt` the native
update time in milliseconds. `background` is an open session whose turn ended while
background work its CLI started still runs (`runtimeInfo.backgroundTasks` or live `runtimeInfo.childSessions`); it turns
`idle` when the last of that work ends, and only that change, like `running` to
`idle`, is a finished reminder (`sessionReminder`). A Controller sends `background`
only after the Relay acknowledged `sessionStates: 3` (asked with `sessionBackground=1`),
and a page channel receives it only with `background=1`; others get `idle` (see
"Enumerated values"). No titles or content travel. A full report replaces the Host's
states and confirms them; the Controller sends one at least every 60 seconds
(`SESSION_STATE_CONFIRMATION_MS`). Other reports change or remove the listed
states and confirm only those. At most 4,096 states per Host are kept.

The Controller reads the sessions it holds open from memory every two seconds and
sends their changes at once: pending approvals or questions read as `waiting`.
Provider catalogs are read about once a minute; a catalog that reports nothing
beyond the open sessions is read again after ten minutes. Catalog states not read
again within three minutes are dropped. Codex reports states from its own catalog,
including threads the Controller does not hold open; other providers report
states only for sessions the Controller holds open, and their others are unknown.

The Relay keeps states in memory while the Host is connected and forgets them when
it disconnects. A subject sees every session on its own Hosts and, on shared
Hosts, only the sessions it created. Session-channel clients opt in with
`states=1`; the website asks only on its activity channel. The `session_states`
frame carries optional `snapshot: true`, `hosts: [{ hostId, online,
confirmedAgeMs? }]`, `states: [{ hostId, providerId, nativeSessionId, state,
updatedAt?, ageMs }]` and `removed`. The first frame on a channel is a snapshot
that replaces everything known before; later frames carry only what changed.
Ages are relative to sending, so clients need no clock agreement. A state counts
until neither its own change nor its Host's last full report is younger than three
minutes (`SESSION_STATE_STALE_MS`); after that clients treat it as unknown. A Host
that is not connected, or no longer accessible, reads as offline. Deploy the Relay
before Controllers that report states.

This synchronization covers website-initiated renames. External CLI rename
notifications are not currently projected into saved Favorites automatically.
Validation includes real HTTP/WebSocket Worker tests, Chromium/WebKit at mobile and
desktop widths, and an isolated Codex 0.155.1 private app-server rename/read test that
verifies persistence across restart without inference. It does not mutate existing
user sessions or restart the shared daemon.


### Shared Codex daemon lifecycle

Codex providers may advertise `daemonControl: true` in Host uplink registration.
The owner-only hosted route `GET|POST /v1/remote/hosts/:hostId/codex-daemon`
forwards the exact `/remote/codex-daemon` uplink route without a Relay session ID.
GET has no body; POST accepts only `{ operationId, revision }`, both UUIDs. POST
uses the existing authenticated, same-origin mutation protection and is audited
as `codex_daemon_restart_requested`. No native command or socket is supplied by
the browser.

`CodexDaemonStatus` reports `revision`, optional `operationId`, `updatedAt`,
optional bounded `message`, and one of `idle`, `restarting`, `ready`, `failed`, or
`unknown`. An accepted intent returns HTTP 202 immediately after persistence.
The Controller serializes intents, deduplicates the latest operation ID, and
rejects old revisions or concurrent new operations with HTTP 409. Readers can
query the last outcome after browser or uplink replacement; they must not infer
that a missing reply means the restart did not execute. A Controller restart
never replays unfinished daemon operations.

Fixtures cover capability registration, strict route/method/body scope, owner
and CSRF authorization, old-Controller rejection, uplink replacement during a
job, persistence failures, and browser polling without mutation replay. Deploy
updated strict-schema Server participants before capability-advertising Hosts.

## Session interaction control

The common session wire advertises `negotiated.sessionControl: true`. It authorizes
Remote operations independently of normalized Agent state and native process
ownership. Every authorized content client shares the Host-owned Session and its
single native observation. Opening another page or an ARDB command does not
transfer that Session or revoke another client's access.

The public Agent snapshot advertises `capabilities.sessionControl: "shared"` for
all providers. The Provider SDK field is deprecated compatibility metadata;
`shared`, `exclusive` and omission remain valid in old snapshots and recordings,
but adapters no longer choose page authorization. Native transport types, such
as stdio or a shared daemon socket, do not determine Remote writer policy.

This `shared` value describes access through the Host, not native connection
mode. Codex/OpenCode native shared services can also admit compatible local tools
directly. Claude/Copilot private SDK runtimes provide shared access through their
owning Host; other tools must use that Host's Remote protocol to participate
without native handoff. See [native sharing and sharing through the Host](providers.md#native-sharing-and-sharing-through-the-host)
for the external-client, ownership and recovery boundaries.

Each content connection receives `session_control` with `agentId`, `revision`,
`access` (`control` or `read_only`), and `available`. An authorized acquisition
returns a private, connection-scoped `token`. The compatible
`session_control_request` actions `acquire` and `take_over` both authorize only
the requesting connection. Neither action revokes another Remote client's
proof or interrupts native work. An outdated revision is rejected.

Legacy `resumeToken`, `retainOnDisconnect` and `clientKind` request fields remain
accepted, but do not reserve a page owner or grant authority on a new connection.
Each reconnect acquires a fresh proof after authorization. `ownerKind` remains
readable in old frames and recordings; current shared connections do not publish
an exclusive Remote owner. A headless ARDB command uses the same shared Session
as a page. Native CLI ownership is reported separately by `nativeOwner`, which
clients cannot forge by changing `clientKind`.

All session mutations carry the current top-level `controlToken`: message send,
steer, cancel, planning, settings, native commands, interaction responses, and
image uploads. The wire checks the connection and proof before processing and
again immediately before native dispatch, after asynchronous validation. Closing
a connection invalidates only its proof. A native ownership change invalidates
all Remote proofs for that Session and rejects further remote acquisition until
the Host resumes it. Stale requests return `session_read_only` without reaching
the provider; already admitted operations may still settle normally. An
acknowledgement never grants authority. Reads and observation remain available.

Shared access does not remove operation admission: native busy state, supported
input delivery modes, operation deduplication and one accepted answer per pending
interaction remain enforced by the public session layer and adapter. Disconnect
or lost acknowledgement does not automatically replay an uncertain mutation.

Activity subscriptions and ARDB observation do not acquire control. The product
fails closed with a Controller update notice if the Host does not advertise this
capability. Legacy mutation frames without a control proof are rejected by
updated Hosts. Proofs are excluded from protocol traces and recording exports;
replay does not restore live authority or native ownership.

### Native stdio handoff

`session_control.nativeOwner` optionally contains `{kind: "native_cli" | "controller", generation}`. It is set only by the Host, never by browser `clientKind`. While present the session is read-only and remote control acquisition is rejected. It describes native ownership, not normalized Agent activity. Clearing it after native resume makes existing content clients reconnect and resynchronize. Each authorized client then acquires a fresh connection proof; there is no exclusive browser owner.

A directory attach may return HTTP 409 `native_session_owned` / `native_session_released` with this public owner identity. An explicit attach with `takeOver: generation` interrupts that exact managed native owner. Ordinary attach, Track and reconnect never supply it. Stale generations, incomplete shutdown, and unmanaged native clients fail without starting a replacement writer. Loopback management addresses and tokens are never part of this contract.

### Identified standalone creation and resume

Standalone HTTP and plugin creation settle `operationId` in the Relay service cache, scoped to the trusted authenticated principal (or the local service authority for unauthenticated local composition). Retries retain the native result but rebuild the response with the current transport `requestId`. Changing creation configuration, requested binding, or resume persistence with the same operation identity returns `operation_conflict`; an uncertain native create/restore is not replayed. Internal Host projection creation does not enter this external settlement path.

Resume accepts an optional UUID `operationId` extension. Explicit callers must only send it to a receiver supporting this extension: existing strict `1.5.0` receivers reject unknown fields, and version negotiation alone does not advertise this extension. The default web resume request remains unchanged without this field. Legacy resume remains an attach/restore request without operation-cache guarantees. Identified-operation deduplication is bounded by the authority scope, retention interval and service lifetime; it does not persist across service replacement.

## Received agent communication (1.6.0)

Timeline item `agent_communication` carries `messageId`, `sender`, `recipient`, and
`text`. It represents a message received from another agent: a delegated task,
follow-up, peer response, or notification. Adapters preserve native identity and
ordering; they must not synthesize a user prompt from a parent task description.
It is conversation content but not human input and has no prompt-edit action.

Codex preserves an `agentCommunication` ThreadItem when supplied by a native
app-server. For existing installations that omit these messages from public
history, the adapter also reads complete `response_item.agent_message` records
from the local rollout path returned by native thread metadata. This compatibility
reader does not require a modified Codex executable. It validates file/session
identity, preserves plaintext and message IDs, and leaves encrypted bodies as
explicit unavailable placeholders. Internal formats are not a stable API.

Received records belong to their recorded turn. The adapter may additionally
read a confirmed parent or direct child's file to recover the current agent's
outgoing messages; it filters by both endpoints and the current history page's
time range. Those mirrored receipts have no local turn ID. Native item-completion
anchors place received records without reordering public history; timestamps
place cross-session receipts, without asserting exact delivery or execution order.
Native public messages take precedence over duplicate local records.

Supplementation runs on initial observation, older history pages, and recovered
snapshots. It does not poll local files or promise live delivery for messages the
native event stream omits. Missing or incompatible local files do not prevent
opening native history; a timeline diagnostic reports incomplete recovery.
Metadata without a local path remains RPC-only. Hooks are not installed or used.

The shared Session View renders attribution and Markdown in Content and All
activity modes. Search keeps User / Assistant messages as its default; All
activity also searches communication text and attribution. Recording, replay,
source-key deduplication, and reconnect use the ordinary timeline contract.
All strict-schema Remote participants must upgrade together to protocol 1.8.0;
this does not change the independent Host uplink envelope version.

## Current session usage

Session status reads `AgentSnapshot.lastUsage`. Usage notifications replace the
latest snapshot; they do not create a usage ledger, historical curve, or model
distribution. Token scope is explicit:

| Adapter | Token snapshot | Current context |
| --- | --- | --- |
| Codex | Native `tokenUsage.total`, scope `session` | `tokenUsage.last.totalTokens` and native model capacity |
| OpenCode | Native session aggregate when available, scope `session`; otherwise the latest populated assistant snapshot, scope `call` | Latest assistant token footprint and native model catalog capacity |
| Claude Code | Latest native result `modelUsage`, summed across models within that snapshot, scope `runtime` | Matching root-model `context_usage`, when supplied |
| Copilot | Native `session.rpc.usage.getMetrics()` session aggregate, scope `session` | Initial `metadata.contextInfo` and independent `session.usage_info` current tokens and limit |

Session and runtime snapshots are cumulative. Claude's runtime scope covers the
current streaming-input `query()` pipeline, including main-loop, subagent and
compaction calls. It starts fresh on native resume and resets on native `/clear`;
it does not establish a persisted session lifetime total. Read the latest
`modelUsage`, never sum successive results or substitute per-turn `result.usage`.
The native `/clear` reset is an accounting boundary, not a supported ARC control:
it changes native session identity and is rejected by the existing identity guard.
Copilot's public experimental metrics RPC supplies a session aggregate on open
and after live usage changes; per-call `assistant.usage` triggers a refresh but
does not replace the aggregate. An unavailable RPC leaves the latest known
snapshot intact; it does not block interaction or fabricate zero usage.

Within a scoped snapshot, `inputTokens` excludes cache reads and writes;
`cachedInputTokens`, `cacheCreationInputTokens`, and `outputTokens` are disjoint
buckets. `totalTokens` comes from the same native measurement or its complete
breakdown. The UI never estimates a total from incomplete fields. Missing means
unknown; zero is a valid value. Legacy usage without `tokenScope` still decodes
but cannot be labeled as normalized session usage.

Independent `contextScope: 'current'` establishes that context fields measure
current occupancy. It does not require a token snapshot. Older Codex adapters
reported cumulative tokens in the context-used field; unmarked context remains
decodable but is not displayed as current context or used to calculate utilization.

Token fields (scope and counters), context fields (scope, used and capacity), and the
legacy cost field update as independent groups. Any defined field replaces its
whole group; omitted fields in that group become unknown. Other groups remain
last known. Empty updates do nothing. The shared `updateUsageSnapshot` function
governs retained history facts and live state. Source identities and revisions
prevent duplicate or superseded usage records from regressing recovered state.

Browser reconnect restores the retained current snapshot, including in ARDB
record/replay. Cold Host attach only displays measurements actually supplied by
the native runtime; it does not reconstruct usage history. Existing snapshots
do not promise persistence across Host restarts. Copilot's experimental metrics
API is used with the pinned SDK/CLI pair; native restart durability is not an ARC
guarantee. Account quota, cost presentation, and historical aggregation are
outside this feature.

The optional usage fields extend the strict 1.6 schema: old unscoped records
remain readable by updated clients, but old strict clients reject new fields.
Deploy Relay and browser assets first and refresh open clients before updating
Controllers to emit scoped usage, including the `runtime` scope. Older Controllers can remain connected; their
unscoped token and context measurements appear as unavailable. The independent
Host uplink version is unchanged.

## Session control over the Host uplink

A Controller that answers a session's file reads without its runtime offers `earlyFileReads=1` in its uplink URL. While a page's stream to a session of that Controller is not ready, the Relay sends the page's `resource_resolve_request`, `resource_request` and `resource_range_request` as `rpc_request POST /remote/file-read` with the runtime `sessionId` and the body `{ providerId, nativeSessionId, message }`, the message addressed with the runtime id; `200` carries the answer, which the Relay addresses to the page, and `204` leaves the read to the stream. A Controller that did not offer the flag is never sent the path, which its uplink schema refuses. See `components/message-links.md` L16.

The Relay owns the control lease of every browser stream. A Controller offers `control=1` in its uplink URL; the Relay answers `control: 1` in `registered` for that offer only, per connection. With the acknowledgement:

- The Controller's wire states `negotiated.sessionControl: true`; the Relay sends one `session_control` frame after the Snapshot, answers `session_control_request` itself (an `acquire` naming the current revision is granted at once; a stale revision gets `session_control_changed`), and refuses a mutation whose `controlToken` is not its stream's live token with `session_read_only`, before anything reaches the Controller. Grants are per stream and not exclusive.
- The Controller keeps no lease: its session wire sends no `session_control`. It refuses a mutation with `native_session_owned` while a terminal holds the session, which is the only place the native owner is decided.
- A refusal for `native_session_owned` revokes that stream's grant and shows the owner on that stream only (`session_control` with `nativeOwner`). The owner is a fact about the stream: the next `acquire` clears it, and nothing reports a terminal's exit. A take-over is the HTTP `attach` with the owner's generation; the client then opens a new stream, which acquires on its own.
- A journal-served stream opens its Controller stream when the first message that needs it arrives, never for reading or control.

Without the acknowledgement a Controller serves no session (`Update the Relay to open sessions.`), and a crude session open or attach for a Host that did not offer it is refused with 409 `controller_upgrade_required`; a journal-served session of such a Host reads from its journal and its first send is refused with the same code. The Hosts list marks a Host that can open sessions with `sessionControl: true`. The fields `resumeToken`, `retainOnDisconnect`, `clientKind`, `ownerKind` and the `take_over` action stay in the schema, unused, until the next session protocol bump.

## Session journals over the Host uplink

A Controller asks for `journal=1` when it connects only if at least one of its providers declares `journal` in its adapter; Copilot, Codex, Claude Code and pi do, so a Controller with one of them asks; a provider that does not declare it stays on forwarding. It uses the journal messages only after the Relay acknowledges `registered.journal: 1`, and there is one journal version. The publisher (`packages/agent-controller/src/journal-publisher.ts`) follows each session of a capable provider while the Host holds it:

- **Open.** `journal_open` claims a generation, fencing every older connection, and `journal_opened` answers with the generation and the watermark to number from. The answer carries no item index and the open has no reset form: the Controller does not need to know what the journal holds. After every open (first attach, a Controller restart, a wake after an idle release, a provider refresh, every recovery) the Controller sends the same things before any live row.
- **Live-only items.** The key of a live-only item names its kind in the session (`todo`), not an occurrence. The positional comparison of `sync` leaves live-only items out: one of the window whose key the journal holds is updated in place when its type replaces its content (`tool_call`, `todo`) and its content differs, one with a new key is appended, and one the window lacks stays. A key that is live-only on one side and native on the other, or a live-only item that cannot be replaced in place, replaces the journal. A Controller start therefore never replaces the journal for a todo board.
- **Window.** The `window` entry is the newest items of the Controller's timeline that fit one message, oldest first, each with its digest unless it is still open. The Relay compares it with the journal and decides, in one place: **unchanged** when the journal already holds it (an open item counts as unchanged when its resident content equals the window's), **appended** when the window only adds items at the end and they fit, otherwise **replaced** by a new epoch that carries the live-only items. Items of the window that are older than the journal's first shared item are not a change: older history is not uploaded until a reader asks for it. A journal that is missing rows is always replaced. The Relay admits a window whole or refuses it: it is refused with `quota_exceeded` only when the meta, the live-only items (capped so that a window always fits beside them) and the whole window do not fit the session's or the Host's budget; the journal is then marked incomplete and taken out of serving, and the session reads through the Controller until a window fits. An unchanged reopen writes no item, epoch or sequence. The Controller never sends an empty window while native history may hold older pages; it reads them first. **Start.** A Controller that also asks for `journalStart=1` hears `registered.journalStart: 1` (only then, so a Controller that did not ask validates its registration as before) and marks a window that holds every item of its timeline, none refused, while native history holds no older page, with `start: true`. The journal keeps it in its meta (`start`), a later window that only extends the journal keeps it, and a replacement without it clears it; while it holds, every page reads `hasOlder: false` at the journal's first item without the Relay asking the Host, so a conversation that begins on screen offers nothing above it (conversation-column V19, N22). A Relay that did not acknowledge it is never sent the field, which its strict uplink would refuse. Contract tests: relay-core `broker-journal-start.test.ts` (real sockets: the acknowledgement only when asked, and the tail of a start window), agent-session-runtime `remote-host-uplink-journal.test.ts`, agent-remote-journal `journal-history-start.test.ts`, agent-controller `journal-publisher.test.ts` and `journal-publisher.relay.test.ts`.
- **Restatements.** After the window, each open restates the background outcomes (`outcome`) and the settled resource bindings (`rebind`) of the whole timeline, and then the head. The Relay ignores a restatement that changes nothing.
- **Live.** Rows are batched for 50 ms and consecutive rows of one item merge. `complete` carries the digest of the whole item. One publication per session is in flight until the Relay acknowledges it, and all sessions share a budget of 64 messages and 16 MiB in flight.
- **Amendments.** `rebind` replaces a resource binding in place and `outcome` applies a background outcome in place. The Relay sends them to journal-served clients as `timeline_resource_binding_replaced` and as an `agent_stream` frame without an epoch. Other runtime events change the Snapshot, which the head carries, so they are not published.
- **Head.** The head is the Snapshot taken when a batch is drained. `attentionItemKey` names the item the Controller's attention cursor points at. A head whose pending interactions changed is published at once.
- **Requests of the Relay.** `journal_fill_request` is answered with `journal_fill`, reading older native history when the items are not in the timeline. `journal_older_request` carries `beforeItemKey`, the journal's oldest item that is not live-only, and is answered with one `prepend` per message and then `journal_older_done`; the Controller restates the outcomes and bindings of the prepended items. A request for a session the Controller does not follow, or has not opened yet, or one that does not fit the 32 the Controller queues, is answered at once with `journal_request_refused`. Native history is read outside the publishing lane, so a head never waits for a read.

### Refusals and recovery

The Relay refuses a publication with `journal_refused`, whose `reason` is one of `fenced`, `invalid`, `quota_exceeded`, `incomplete` and `sequence_gap`; it names no item. Sequences of one generation are contiguous: a refused entry never consumes its sequence, and every later entry is a `sequence_gap`, or `incomplete` if it sends the refused sequence again. There is one recovery: the session opens again with a backoff that grows with failures close together (and starts over after a minute of publishing), and sends the window again. That covers every refusal, a refused open (`journal_open_refused`, reason `unavailable`), a missing acknowledgement (30 seconds), a lost connection, a held-event overflow and a message that does not encode. Only a refused live `append` (or a refused window) marks a journal incomplete and takes it out of serving; the window of the next open rebuilds it.

- A prepend refused for `quota_exceeded` leaves no hole: the journal stays whole and served, the Controller answers `journal_older_done` with `olderAvailable: false`, and the session does not open again; older history for the session has ended.
- A provider observation without `itemIdentity` stops the session (`journal_session_stopped`, reason `identity_missing`) and unserves it.
- A row or item the wire refuses is dropped with a `journal_row_rejected` diagnostic; the session continues.
- A session whose head cannot be encoded, or whose provider breaks the identity contract, is stopped and `journal_unserve` tells the Relay to clear the head, so browsers read it through the Controller again.
- **A CLI that refuses the Controller.** A Controller answers an attach refused by the CLI for its own reason with 409 `session_in_use` and the reason (`writer_elsewhere` when another process is the session's writer, `turn_running`) and `retryAfterMs` when the adapter knows it; the Relay words it in fixed copy that names the active writer and offers a retry. For a session the Relay reads from its journal, the Relay answers the attach with the binding instead, keeps the refusal for it, and tells its pages in `session_control` (`nativeRefusal`, read-only, unavailable); a page's `acquire` asks the Controller again, and an attach that succeeds clears the refusal. Nothing offers a take-over of such a session (O48).
- **The input id and the settlement of a send.** A Controller passes a `send_message`'s `operationId` to its adapter as the input id; a CLI that keeps client ids records it with the user row, which the adapter reports as `clientMessageId` (Codex's `clientUserMessageId`, Claude Code's message uuid). A `send_message` with `settle: true` sends nothing: the Controller answers whether that operation's input reached the CLI from the timeline it read from native history: `command_acknowledged` when a user row carries the id, `protocol_error` `input_not_delivered` when none does and nothing runs that could still record it, `operation_outcome_unknown` otherwise and always for a CLI that keeps no client id. A page asks it for each message whose delivery it does not know, once the session is ready again, and never sends a message twice to learn its outcome (gap 5). Strict-schema participants update together: the Relay first, then every Controller.
- **A usage limit.** `runtimeInfo.usageLimit { resetsAt? }` says the account's usage or rate limit stops the session's turns until `resetsAt` (milliseconds since the epoch, when the CLI says); the adapter reports it from its CLI's documented signal and clears it when a turn starts again, and the turn it stopped fails with `code: "native_usage_limited"`. An attach refused for a usage limit (503 `native_usage_limited`) carries `resetsAt` too, from the Controller through the Relay. A page says when the limit resets and holds its sends until then (gap 3). Strict-schema participants update together: the Relay first, then every Controller.
- **A session goal.** `runtimeInfo.goal` carries the completion goal a session works toward, as its CLI keeps it: `objective`, `status` (`active`, `paused`, `blocked`, `usage_limited`, `budget_limited`, `complete`) and, when the CLI keeps them, `iterations`, `tokensUsed`, `tokenBudget`, `timeUsedSeconds`, `lastReason`, `startedAt`, `updatedAt`. `actions` lists what a person can do to it now (`clear`, `pause`, `resume`), each a command of the session's directory with the arguments to run it with; a page runs them through `execute_command` and draws no action the adapter did not offer. The page only reads it: a goal is set by the person's own `/goal` command, and the adapter reports the CLI's record after it (Claude Code's transcript, Codex's `thread/goal/*`). Strict-schema participants update together: the Relay first, then every Controller.
- **Visibility.** A Controller that also asks for `journalShown=1` receives `journal_shown { sessionKeys }`, the complete set of its sessions that pages show now (at most 4,096, each once), on registration and on every change. A page shows a session while its journal-served stream that negotiated for content is open; an activity observer does not count. The Controller keeps a shown session attached, so its CLI's events keep reaching the page, and lets a session no page shows go after the release grace its provider's declared behaviour gives (`session-core/residency.ts`). The Relay attaches a shown session that the Controller does not hold on the current connection, so a restarted Controller takes the shown sessions back at once. A Controller that did not ask is sent nothing. A Controller that also asks for `journalWarm=1` gets `warm { members: [{ sessionKey, agentId }], limit }` in the same message: the ranked keep-warm set (at most 64, each once, best first) and the owner's per-Host limit (0 is off); the Controller keeps up to `limit` of them resident. A page that negotiates `preparing: true` is told in `session_control` (`preparing: true`) while the Controller starts the session's runtime; a Controller never sees the flag. See `components/host-warm-set.md`.
- The Relay records a `journal_window` for every window (`agentId` is the session key, `reason` is `unchanged`, `appended`, `new`, `incomplete`, `open_item` or `changed`, and `bytes` is the window's encoded size), a `journal_request` for every fill or older-history request (`reason` is `fill` or `older`), and `journal_quota_exceeded` when it refused a publication for its quota. The diagnostics carry no content.

A Controller advertises diagnostic delivery 4, which delivers the journal diagnostics of the Relay and of the publisher (`journal_session_stopped`, `journal_row_rejected`); `GET /remote/controller-update` reports it as `diagnosticDelivery: 4`.

### Stable resource ids

Resource ids of timeline rows are keyed hashes of agent, locator and content, so they stay the same across Controller restarts and a journal row's binding keeps naming a readable resource. Two files in the Controller state directory (`AGENT_HOST_STATE_DIR`, default `~/.agent-remote-control/agent-host`) back this:

| File | Mode | Content |
| --- | --- | --- |
| `resource-id.key` | `0600` (directory `0700`) | The secret behind the ids. It is created once, written atomically, and tightened to `0600` if found readable by others. |
| `resource-id-index.json` | `0600` | A bounded index (10,000 entries) from each resource id to where its bytes came from and their sha256, written after a short delay. |

After a restart, a read of an id the Relay has no record of is answered `pending`, the bytes are read again through the session's resource reader, and they are served only when their sha256 is the remembered one; otherwise the answer is `unavailable` ("Resource content changed."). Never delete either file while sessions with images matter: removing `resource-id.key` changes every id, so journaled history loses its readable images and every client must reload; removing only the index makes old images `unavailable`. Both files are local secrets or derived from them and are never to be copied to another machine or shared.

## Generic resource input

Public Remote protocol 1.8.0 adds generic resource messages and strict resource capability fields. All public participants must upgrade together; independent uplink envelope versions remain unchanged. Older public clients are rejected during negotiation rather than receiving unsupported snapshot fields.

`resourceInput` is an optional capability independent of image input. `resource_upload_begin`, `resource_upload_chunk`, and `resource_upload_finish` use the full-session stream with the existing control lease and a separate `resource_upload` authorization action. A completed receipt contains a stable `resourceId`, display name, media type, byte length and SHA256. Zero-byte files are supported. Defaults are 50 MiB per file, eight resource references per message and 100 MiB of distinct resource bytes per message. Upload chunks contain at most 32 KiB and resume from the persisted offset; repeated identical chunks and finish requests are idempotent.

An ordered `MessagePart` with `type: resource` carries only `resourceId` and `label`. The receiving Host resolves the resource in the authenticated principal/provider/native-session scope and verifies the stored bytes before native dispatch. A native timeline `UserMessagePart` uses the `input-resource:<resourceId>` locator plus display metadata. Display labels such as `[resource #1]` are not storage identities or authorization grants.

`resource_download_request` and `resource_download_result` transfer at most 32 KiB with the declared total length and SHA256. Reads require session read authorization, not a current control token, so an authorized read-only session can download historical attachments. The receiver verifies the complete length and digest. Generic files do not use the existing whole-image `resource_response` payload. Resource metadata recovered from native text is descriptive: it never grants access to a supplied path, and downloads must resolve the ID against the scoped store.

## Call For Support

`call-for-support.ts` describes profiles, mandates, calls, reports, rosters and groups. Teams gain the `requester` role, `released` members, member `model`, `reasoningEffort`, `access`, `workspace` and `usage`, `callForSupportCallId` on messages and `Team.callForSupport`; `TeamCreate`, `TeamAction` and `TeamHostCall` gain the group operations, and `TeamDelete` removes an archived group. The uplink negotiates `callForSupport: 1` (only with `teamSuccession`); the Controller names its read-only providers with `readOnlyProvider=<id>` query parameters next to `callForSupport=1`, never in provider descriptors, which older Relays validate strictly. `support_group_states` tells a Controller which of its groups were archived or removed. Controller paths `/remote/team/support-bundle` and `/remote/team/support-patch` exchange bundles and patches. See [Call For Support](call-for-support.md).

## Message search

`GET /v1/search?q=<words>&limit=<n>` searches the text of every chat the caller may read (the person's messages and the agents'
prose, never tool output or credentials) and answers `MessageSearchResult`: matches newest first, each naming the Host, Provider,
native session and the journal item key the timeline entry carries, with an excerpt and its marked ranges, and `complete: false` when
a Host could not be searched. The schema and the match rule are `agent-remote-protocol/src/message-search.ts`; the fixture
`fixtures/message-search.v1.json` holds valid and invalid requests and answers and one exchange, consumed by the protocol, the Relay
route and the client. The design clauses are `components/message-search.md`.
