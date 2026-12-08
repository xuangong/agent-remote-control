# Coordination notices: approvals and board items
Module: `agent-relay-core/src/tasks.ts` (`APPROVAL_SETTLE_MS`, `withoutUnsettledApproval`, the notice of a pending approval and its resolution), `teams.ts` (the Host's poll), `bot-calls.ts` (`get_sub_session_status`, `create_bot` with an item, the delivery of item notices), `bot-board.ts` (`notices`, `assignItem`, `writeBoard`), `assistants.ts` and `tasks.ts` (`notice`, held); `agent-remote-protocol/src/task.ts` (the `resolved` frame); `agent-controller/src/bot-tools.ts` (the tool words); `agent-client-web/src/react/items/TaskInputItem.tsx` and the `timeline.sub.resolved` words; tests: `approval-notices.test.ts`, `bot-board.test.ts`, `bot-calls.test.ts`, flows E15 and E15f.

| Clauses | Gaps when written | Closed by a test | Not tested, with the reason |
|---:|---:|---:|---:|
| 7 | 7 | 7 | 0 |

A coordinator hears what needs it, once: a request for the person that is real, an item it gives or takes away. What clears on its own, and what it wrote itself, does not start a turn of the one it concerns.

## A sub-session's pending approval
- N1. A sub-session that asks for an approval needs the person at once (its state, its tile, the page), but its bot is given the notice only when the request is still pending `APPROVAL_SETTLE_MS` (10 s) after it started: the Host's poll leaves it out until then. A request that clears within the window, as one the worktree folder rule approves does, is withdrawn (the notice is cancelled) and the bot never reads it. A sub-session that ends with the notice not given withdraws it too. (Tests: `approval-notices.test.ts` > "does not tell the bot of a request that clears within the settle window…"; E15f.)
- N2. A request the bot was told of and that then clears is followed by one `[Sub-session … · no longer needs the person · …]` input naming what it waited on. It waits for the bot's next input (an acknowledgement), so it starts no turn by itself. (Tests: `approval-notices.test.ts` > "tells the bot of a request still pending after the settle window, and marks it resolved…".)
- N3. `get_sub_session_status` shows a pending approval as `pending_approval`: its summary, since when (`since_ms`) and for how long (`waiting_for_ms`); it is gone once the request clears. An input of unknown delivery still shows as `waiting`. (Tests: `approval-notices.test.ts` > "shows a pending approval in get_sub_session_status…"; E15f.)

## Board items
- N4. A bot created for an item (`create_bot` with `item`) is linked on the item as `bot: <name>`. Its Host and folder are its own details, never the item's. (Tests: `bot-calls.test.ts` > "links a bot created for an item by its name…"; E15 "starts a sub-session on another Host".)
- N5. The `host` and `folder` links of an item say where its current assignee works: when the item moves to another assignee, by a board write or by work handed away with it, the old assignee's place leaves the item, and the new one's is added when there is one. A board write that sets the links itself keeps them. (Tests: `bot-calls.test.ts` > "links a bot created for an item by its name…"; E15.)
- N6. An assignee change tells the old assignee once that the item is no longer its own (`no longer yours`) and the new one that it is (`assigned to you`, with the brief). (Tests: `bot-board.test.ts` > "tells the assignee when its item is retitled…", > "assigns to the bot itself, its standing staff or its sub-sessions…".)
- N7. A new title or brief written by the board's bot reaches the item's assignee with its next input and does not wake it; a result tells it nothing; a cancellation, and an edit by the person, wake it. (Tests: `bot-board.test.ts` > "tells the assignee when its item is retitled…"; E15 "a bot hands an item of its board to another bot".)
