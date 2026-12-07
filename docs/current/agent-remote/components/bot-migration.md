# Bot migration and smart reading for bots
Module: `agent-remote-protocol/src/bot-migration.ts` (the refusal rule, the limits, the move record and status, the texts the Relay frames), `testing/bot-migration.vectors.ts` (the table the Relay and the page read); `agent-relay-core/src/bot-reading.ts` (which sessions are read from their journals), `bot-migration.ts` (`BotMigrations`: checkpoint, move, proposals, predecessor reads), `team-routes.ts` (the move routes), `window-workspaces.ts` (`moveBotSession`), `inboxes.ts` (an inbox found by its move's origin), `broker.ts` and `team-service.ts` (the ports); `agent-controller/src/bot-tools.ts` (`propose_move`, `report_move_readiness`, `read_predecessor`); `agent-client/src/client/move-client.ts`; `agent-remote-lab/src/conversation/assistant/MoveDialog.tsx`, `move-checks.ts`, `StatusLog.tsx` (the moves), `features/settings/SmartReading.tsx` (the note).

| Clauses | Gaps when written | Closed by a test | Not tested, with the reason |
|---:|---:|---:|---:|
| 20 | 20 | 18 | 2 |

The owner approved both on 2026-12-07: a bot's main session is always read from the Relay's journal, and a bot can move to another computer, and to another agent, under control. A move keeps the bot: its id, name, mission, memory, board, routines, pages, group and sub-sessions stay; only its main session changes.

## Smart reading for bots' main sessions
- M1. A bot's main session (the session its view shows, the one that talks with the person) is read from its journal whatever the Host's smart reading switch says; a sub-session, a triage, a review and a plain session follow the switch (`createBotReading`, `JournalGate.readingEnabled(hostId, providerId, sessionKey)`). A bot that moved is read on its new Host and no longer by this rule on its old one.
- M2. Turning the switch off closes the journal-served streams of the provider's sessions (1012) except those of bots' main sessions.
- M3. When a Host becomes ready, each bot's main session on it that has no journal head yet is attached once, so its Controller publishes one.
- M4. The Host's Smart reading setting says, under its switches, that a bot's main conversation always uses smart reading.

## Starting a move
- M5. `GET /v1/remote/bots/<botId>/move` answers the bot's `MoveStatus` (where it is, the move under way or the last one, the bot's proposal, its moves newest first, when it may move again); `POST` with `{ hostId, providerId, cwd }` starts a move. Owner only; an unknown bot is 404, a malformed target 400.
- M6. A bot proposes a move with `propose_move` (host, why, optionally the agent and the folder) when its Host has been overloaded, flapping or offline for a while; nothing moves until the person confirms it. The proposal waits 24 hours; a start to the proposed Host is the bot's move (`by: 'bot'`) and clears the proposal. Automatic moves do not exist.
- M7. `moveRefusal` is the one rule, first match wins: a move under way (`move_in_progress`), a move within the hour (`move_cooldown`), the same Host and agent (`target_same`), a Host the account does not have (`target_unknown`), offline (`target_offline`), without the agent (`target_provider_missing`), overloaded (`target_overloaded`), the bot in a turn (`bot_working`) or waiting for the person (`bot_needs_you`), no journal head of its main session (`source_no_journal`). The Relay answers a refusal as 409 with the code; the page reads the same rule for what it knows.

## The checkpoint
- M8. A start queues a checkpoint frame in the bot's inbox (`[Move · checkpoint · …]`): let native subagents finish or stop them, leave sub-sessions running, commit and push to a branch the other Host can fetch, write a handoff note, bring the board up to date, then call `report_move_readiness`.
- M9. The Relay waits for the report for `MOVE_READINESS_WAIT_MS` (10 minutes); without one the move fails as `readiness_timeout` and nothing changes.
- M10. A report of not ready ends the move as `not_ready` with the bot's reason; nothing changes and the person may start again at once. A report of ready keeps the handoff note and the branch, and the move waits for the bot's main session to be idle (its reporting turn ends), up to `MOVE_IDLE_WAIT_MS`, else `idle_timeout`.

## The move
- M11. In order: the gist of the last turns is read from the journal; a new session of the chosen agent is created on the target in the chosen folder; the bot's inbox (board, routines, pages, work log) takes the new session as its seat and records the move; only input still queued goes on to the new session (what was delivered stays the old session's history); the bot's live sub-sessions take the new session as their owner and keep running where they are; the standing instructions are to be sent again; the bot's view is bound to the new session (`moveBotSession`, the one rebind of a bot's conversation rule 1 leaves to the Relay); the opening note is queued after the standing instructions; the old runtime is released.
- M12. Between the inbox change and the view's rebind the inbox is found by its move's origin, so nothing else archives it.
- M13. The opening note (`[Move · you moved here · …]`) carries where the bot came from and went, when, the handoff note, the branch to fetch, the open board items and the gist of the last turns, and names `read_predecessor`.
- M14. A step that fails ends the move as failed with its code (`create_failed`, `rebind_failed`, `move_failed`, `bot_gone`) and the Relay's words; a refused rebind puts the inbox and the sub-sessions back as they were, and the bot stays where it was.
- M15. One move per bot per hour (`MOVE_COOLDOWN_MS`), counted from the last recorded move; at most one move under way per bot.
- M16. The moves (from Host, agent and session; to Host, agent and session; when; who asked) are kept with the bot's inbox, the newest `BOT_MOVES_KEPT` (20), and survive a Relay restart. The presence record carries them, and the Status log lists them newest first.

## Reading the predecessor
- M17. `read_predecessor` reads the conversation of a session the bot moved from, from the Relay's journal, even while its Host is offline: `back` 1 is the last session it moved from, 2 the one before, through every kept move; a page holds at most 40 turns of the person and the bot, newest last, with the cursor (`older`) of the page before it; `query` keeps only the turns that contain it. A bot that never moved has no predecessor.

## The page
- M18. A standing bot's details hold a Computer section on the Setup tab: the bot's proposal with Review the move, the move under way or the last one, when it may move again, and Move to another computer…. The dialog picks the computer, the agent and the folder (the proposal's, else the current one), lists the checks the page can make through `moveChecks` (connected, offers the agent, not in a turn or waiting for the person, not moved in the last hour) and that the bot reaches a checkpoint first; Move stays closed while a check fails and the refusal is said. A refusal of the Relay is worded by its code and leaves the form usable; after the start the dialog follows the move until it ends.
- M19. The words are in English and Chinese.

## Not tested, with the reason
- M20. Move phases and proposals are kept in memory: a Relay restart forgets a move under way (the bot stays where it is) and a proposal. Persisting them is deferred. Not tested: a Durable Object eviction is not reproduced below the smoke tier. Cloning a pushed branch into a new folder of the target is deferred: the target folder must exist, and the opening note tells the new session to fetch and check out the branch.

| Clause | Test(s) that prove it |
|---|---|
| M1 | `agent-relay-core/src/bot-reading.test.ts`; `broker-journal-bots.test.ts` > "reads a bot's main session from its journal with the switch off", "does not read a session that is no bot's main session…"; `e36-bot-migration.e2e.ts` (switch off on both Hosts) |
| M2 | `journal-sessions.test.ts` > "keeps the streams of a session the gate still reads…"; `broker-journal-bots.test.ts` > "keeps a bot's stream open when the owner turns the switch off" |
| M3 | `broker-journal-bots.test.ts` > "asks the Controller for a bot's main session that has no journal head yet…" |
| M4 | `ComputerSettings.test.tsx` > "says beside the switches that bots' main sessions always use smart reading" |
| M5 | `presence-service.test.ts` > "the move routes"; `move-client.test.ts`; `e36-bot-migration.e2e.ts` |
| M6 | `bot-migration.test.ts` (relay) > "a move the bot proposes"; `task-worker.test.ts` (the tool's call); `bot-move.spec.ts` > "shows the bot's proposal…" |
| M7 | protocol `bot-migration.test.ts` (every vector row); relay `bot-migration.test.ts` > "what refuses a move"; `move-checks.test.ts` > "reads the shared rule" |
| M8 | relay `bot-migration.test.ts` > "asks the bot to reach a checkpoint…"; protocol `bot-migration.test.ts` > "what the bot reads"; `e36-bot-migration.e2e.ts` |
| M9 | relay `bot-migration.test.ts` > "asks the bot to reach a checkpoint and waits for its report, bounded in time" |
| M10 | relay `bot-migration.test.ts` > "ends the move with the bot's reason when it is not ready…", "waits for the bot's turn to end…", "gives up when the bot's last turn does not end in time…" |
| M11 | relay `bot-migration.test.ts` > "waits for the bot's turn to end, then moves its main session and keeps who it is", "keeps the bot's sub-sessions where they run…", "moves to another provider…"; `window-bots.test.ts` > "binds a bot's view to its new main session after a move…"; `e36-bot-migration.e2e.ts` |
| M12 | relay `bot-migration.test.ts` (the inbox keeps its id through every move) |
| M13 | relay `bot-migration.test.ts` > "opens the new session with its standing instructions, then the handoff note…"; `e36-bot-migration.e2e.ts` |
| M14 | relay `bot-migration.test.ts` > "a move that cannot bind the view" |
| M15 | relay `bot-migration.test.ts` > "allows one move per bot per hour"; `e36-bot-migration.e2e.ts` (the second move is refused) |
| M16 | relay `bot-migration.test.ts` (the move record); `presence-service.test.ts` > "the moves in the status log"; `MoveDialog.test.tsx` > "lists the bot's moves in its status log…" |
| M17 | relay `bot-migration.test.ts` > "reading the predecessor"; `e36-bot-migration.e2e.ts` (with the first Host stopped) |
| M18 | `MoveDialog.test.tsx`; `move-checks.test.ts`; `bot-move.spec.ts` (Chromium and WebKit, desktop and phone) |
| M19 | `bot-move.spec.ts` (en-US and zh-CN) |
| M20 | not tested |
