# Bot messages: priority and the order of input
Module: `agent-remote-protocol/src/team.ts` (`TeamMessage.priority`, `NORMAL_HOLD_MS`, `URGENT_PER_HOUR`, the `bot_message` call), `task.ts` (the `· urgent` frame); `agent-relay-core/src/message-default-priority.ts` (`defaultPriority`: the priority of a message that names none), `assistants.ts` (`deliver`: the priority, the hourly limit), `team-delivery.ts` (`withoutHeldInput`: what the Host is given), `bot-calls.ts`; the Host: `agent-controller/src/bot-tools.ts` (`message`), `team.ts` (`inputRank`: the order a session reads its input). Design: `docs/superpowers/specs/2026-12-08-coordination-gaps-design.md` section 4.

| Clauses | Gaps when written | Closed by a test | Not tested, with the reason |
|---:|---:|---:|---:|
| 6 | 0 | 6 | 0 |

- B1. `message` takes `priority: urgent | normal`; the Host passes only what the bot named. The Relay gives a message that names none urgent when its status is `needs_input`, `done` or `failed`, when the sender is the receiver's chief, when it names a board item the receiver is the assignee of, or when it answers (reply_to) a message of the receiver that went urgent; otherwise normal. An ack has no priority and is unchanged: it never starts a turn. The result says the priority the message went at. (Tests: relay-core `message-default-priority.test.ts`, `message-priority.test.ts` > "a message that names no priority"; controller `task-worker.test.ts` > "messages between assistants"; protocol `message-priority.test.ts`; flow E37.)
- B2. An urgent message is given to the Host at once, so an idle receiver's turn starts, as every message did before. It never interrupts a running turn. Its frame ends `· urgent`, and the frame parses back with `urgent: true`. (Tests: relay-core `message-priority.test.ts`; protocol `message-priority.test.ts`; controller `task-worker.test.ts` > "starts no turn for a normal message…".)
- B3. A normal message is kept back from the Host, like an ack, while nothing else is queued for the same seat. It goes with the next input for that seat (an urgent message, a sub-session result, a routine run, the person's words), or by itself once it has waited 30 minutes (`NORMAL_HOLD_MS`). It takes the acks that wait with it. What is already on its way is never kept back. (Tests: relay-core `held-input.test.ts`, `message-priority.test.ts`; controller `task-worker.test.ts`.)
- B4. A session reads its waiting input in this order: what the person wrote or needs, then what the rest is read with (its standing instructions and their updates, the work log of its answer sessions, so they stay one frame ahead; E15 found this on 2026-12-09), then urgent messages, then task updates (sub-session results), then normal messages and rooms. Within a rank, the oldest comes first. This holds for a main session's joined task updates and for an inbox's one-by-one delivery. (Tests: controller `input-rank.test.ts`, `task-worker.test.ts` > "starts no turn for a normal message…".)
- B5. One sender may send one receiver at most 10 urgent messages in an hour. The next is sent as normal, and the result says `priority: normal` with the reason. (Tests: relay-core `message-priority.test.ts` > "sends the eleventh urgent message…".)
- B6. A Claude session keeps sending the schema of a tool it loaded until its conversation is compacted, across a live tool change and a Controller update (Claude Code records the definitions it sent). A call is checked against the server's current schema, so a parameter the recorded schema lacks still reaches the tool. A new parameter therefore never carries a rule a stale session must follow: B1 makes urgent what must be urgent without it. The standing instructions name the parameters of recent releases in one line (`NEW_TOOL_PARAMETERS`), part of the core text, so a release that adds one sends them again and a stale session knows it may pass it; each entry is a parameter of the tool. Sessions are never compacted or restarted for it. (Tests: claude `tool-schema-refresh.local.test.ts`, a native assumption; protocol `bots.test.ts` > "names the tool parameters of recent releases…"; controller `bot-tools.test.ts` > "has every new tool parameter…".)

- B7. A delivered message's receipt keeps no priority (like its chain and ack), so a Team holding one stays valid. (Tests: relay-core `held-input.test.ts` > "keeps no priority in the receipt…"; flow E38 answered 409 before this on 2026-12-09.)

E2E: `packages/agent-e2e/flows/e37-message-priority.e2e.ts` (E37).

| Clause | Test(s) that prove it |
|---|---|
| B1 | relay-core `message-default-priority.test.ts`, `message-priority.test.ts`, controller `task-worker.test.ts`, protocol `message-priority.test.ts`, E37 |
| B2 | relay-core and protocol `message-priority.test.ts`, controller `task-worker.test.ts` |
| B3 | `held-input.test.ts`, `message-priority.test.ts`, `task-worker.test.ts` |
| B4 | `input-rank.test.ts`, `task-worker.test.ts` |
| B5 | relay-core `message-priority.test.ts` |
| B6 | claude `tool-schema-refresh.local.test.ts` (native), protocol `bots.test.ts`, controller `bot-tools.test.ts` |
