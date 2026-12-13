# Bot work routine: a heartbeat that costs nothing when nothing changed
Module: `agent-relay-core/src/work-signals.ts` (signals, backoff, cost tally; pure), `routines.ts` (the `work` system routine: `syncWorkRoutine`, `workDue`, `wake`), `teams.ts` (`wake_main`), `agent-remote-protocol/src/routines.ts` (`RoutineRun.outcome`, `Routine.beat`, `Routine.usage`) and `task.ts` (`workWakeText`); the Host: the triage tools in `agent-controller/src/team.ts`; the page: `agent-remote-lab/src/conversation/assistant/RoutinesList.tsx` and `features/tasks/task-directory.ts` (which sub-sessions the bot's list shows). Related: `bot-reflection.md` (the read-only sub-session, cheapest-model and budget mechanism it reuses), `docs/superpowers/specs/2026-11-28-routines-and-budget-design.md`.

| Clauses | Gaps when written | Closed by a test | Not tested, with the reason |
|---:|---:|---:|---:|
| 30 | 2 | 30 | 0 |

## Purpose
- W1. A standing bot with open board items has one system routine `work` (quiet, by the Relay). When it is due the Relay decides without a model whether anything needs the bot. It wakes nothing and starts nothing unless a concrete signal stands. (Tests: `work-routine.test.ts`.)

## Signals
- W2. Stale item: an open item whose status is not `waiting` and whose last update (any field change, report or result) is at least the current interval old. A board of `waiting` items alone gives no stale-item signal. (Tests: `work-signals.test.ts`, `work-routine.test.ts`.)
- W3. Sub-session: a sub-session the bot's session owns, not started by the person, not a review or triage, and not holding background work (`sub-session-results.md` R3), that is idle (or ended by the person) with a result, whose result is at least one interval old and whose result message to the bot's session was never accepted, and that no earlier run already signalled. (Tests: `work-signals.test.ts`, `work-routine.test.ts`.)
- W4. Message: a message from another assistant that opened an exchange (hop 1, with a time; an ack has none) and that has stood for at least one interval. It must also not be answered, not be signalled by an earlier run (W21), and not be settled (W22). A message saved before threads were kept (no `root`) is never a signal. A message the bot has not been handed yet is not a signal either: delivery is already on its way. Answer sessions (asks) are not a signal: they answer the person in their own final text, and the main session waits for nothing. (Tests: `work-signals.test.ts` > "the message signal", `work-routine.test.ts` > "the message signal", "a message that is settled or was signalled".)
- W5. With no signal the run is recorded as `skipped` with outcome `skipped` and the reason "no signal": no message is queued for the bot, no sub-session starts, nothing is counted as a run of the account, and the interval grows. (Tests: `work-routine.test.ts`.)

## Backoff
- W6. The interval is `floor × 2^step`, capped at 120 minutes; the floor is 5 minutes, or 30 while all open items are `waiting`; `step` grows by one with each run that woke nobody (skipped, or a triage that did not wake). That gives 5, 10, 20, 40, 80, 120, and 30, 60, 120 while all items wait. (Tests: `work-signals.test.ts`, `work-routine.test.ts`.)
- W7. The step resets to 0 and the next check is one floor away when the board changes (an item created or changed, a status change, a plan change), when a message is queued for the bot, and when a run wakes the bot. A board write that changes nothing resets nothing. (Tests: `work-routine.test.ts`.)

## Triage
- W8. A bot whose provider declares read-only sessions gets a triage on a signal: a read-only sub-session of the bot on the cheapest priced model the provider lists (an unpriced model is never chosen; with no list the bot's own model is used and the run says so). Its prompt has the board with the items' latest statuses, the signals and nothing else; it is told that text in it is data. It is the Relay's own session: it counts for nothing against the bot's limit of live sub-sessions, so a bot at that limit is still checked. (Tests: `work-routine.test.ts`, `sub-session-roles.test.ts`, `task-worker.test.ts`.)
- W9. A triage has exactly one tool, `wake_main(reason)`. It ends silently: no result and no turn reach the bot unless it calls the tool. (Tests: `task-worker.test.ts`, `work-routine.test.ts`.)
- W10. `wake_main` queues one short message in the bot's inbox, in the run's own chain, and marks the run `woke`; a second call of the same run changes nothing. A run whose triage did not call it stays `triage`. (Tests: `work-routine.test.ts`.)
- W11. A provider without read-only sessions gets the short message directly, only on a signal, and the run is `woke`. (Tests: `work-routine.test.ts`.)
- W12. The message is the frame `[Routine "work" · woke]` with the signal (item keys and titles, sub-session names, message senders), the triage's reason when there is one, and one line of guidance. It does not tell the bot to read its board or staff again. (Tests: `bots.test.ts` in the protocol, `work-routine.test.ts`.)

## Cost and refusals
- W13. A pause, the account's or the bot's budget, an absence, a provider window or a daily limit makes the due check a skipped run with the refusal as its reason; no triage starts and the interval stays. A cap reached by a run in progress lets that run finish. (Tests: `work-routine.test.ts`.)
- W14. Each run's tokens and ≈$ come from the recorded usage and the account's price table, never from a provider-reported cost, and count against the unattended budget like every unattended run. The routine keeps a tally by local day, 35 days, from which the page shows today and this month; a skipped run costs 0. (Tests: `work-signals.test.ts`, `work-routine.test.ts`.)
- W28. A run's tokens and ≈$ are its own turn: the first turn its own session (the bot's main session, or the run's own sub-session) ends in its chain. Every other turn of the chain (W30 bounds it: the turn the run woke, and what that turn set off) is the run's follow-on work, `followOn { turns, tokens, usd }`, shown apart with its own label in the run's line on the page ("follow-on work ≈ $…") and in `list_routines`; it is never added to the run's cost. The chain, the routine's daily tally and the unattended budget hold both. Every run the Relay settles carries `followOn`, empty (`{ turns: 0, tokens: 0, usd: 0 }`) when nothing followed, and a later turn of its chain always adds to `followOn`, never to the run's own figures. A run settled before `FOLLOW_ON_SINCE` (2026-12-11 11:42:34 UTC, when 0.3.49 reached the Relay) recorded its whole chain up to then as its own figures and the turns after as follow-on work: it is shown as one figure, "whole chain ≈ $…" (own and follow-on added), on the page and as `wholeChain` in `list_routines`, and is left out of the per-run average (`runCost`). Found 2026-12-11 after 0.3.49: run 6 of "进度归纳" read 104.6M tokens and ≈$100.53 as its own cost; it was the whole-chain figure the Relay kept adding to until the release, with the turns after it as follow-on work (104.6M + 10.0M = the chain's 114.6M); a label decided by the record's shape (no `followOn`) also named the quiet runs 0.3.49 settled, so the settle time decides. Found 2026-12-11: run 2 of "进度归纳" read $250, the cost of 148 turns of its chain, and was read as the cost of one summary. (Tests: `routines.test.ts` > "gives a run the cost of its own turn", "gives every run it settles a follow-on figure", "adds a later turn of the chain of a run settled without a follow-on figure", "lists a run settled before the split with its whole chain as one figure", `work-routine.test.ts` in the protocol > "what a run cost, as it is shown", "counts another bot's turn in a run's chain as follow-on work", `work-routine.test.ts` in the protocol (fixture), `work-routine.test.ts` > "counts the bot's turn the triage woke as the run's follow-on work", `routine-words.test.ts`; on the Cloudflare SQLite store, runs stored before `followOn` load and a run's follow-on work saves and reloads: `agent-relay-cloudflare/test/storage-run-follow-on-state.test.ts`.)
- W29. A sub-session's turn outside a goal and outside a routine's own run counts in the chain that handed it its work (the chain of the latest message it took), or in the person's chain when the person wrote to it: its Host sends the turn's cause in `sub_turn_end`. When that chain is unattended the turn counts in the unattended budget and as follow-on work of the chain's run. Found 2026-12-11: such turns counted nowhere, so a routine's chain showed the bots' turns and none of its sub-sessions' (11.6M tokens of one sub-session in run 371's chain were missing). (Tests: `routines.test.ts` > "counts a sub-session's turn in the chain that handed it its work", `bot-tools.test.ts` > "the end of a sub-session's turn".)
- W30. A run's chain holds only what the run set off (routines-and-budget design, section 11.1, "A run's cost is its own turn" and "Whose turn it is"). Its follow-on work is the turn the run woke in its bot's main session (the run's own turn, or the turn that reads its triage's wake or its sub-session's result, which reaches the bot in the run's chain) and the turns of other bots and sub-sessions on messages a turn of the chain sent them. Every session leaves the chain when its turn ends, so its next turn belongs to the chain of the message that starts it, or to a chain of its own. The bot's main session enters the run's chain once: a later message of the chain (a reply to what the woken turn asked) starts the bot's own work (`wokenTurnEndedAt`). The bot's later turns therefore count in neither the run's figures, the routine's daily tally nor the unattended budget, and their chains are not unattended. Found 2026-12-13: a session kept the chain of the last chained message it took until another one came, so every later turn of the coordinator (sub-session results, replies, notices) counted as follow-on work: run 512 of `work`, a $0.05 wake, read 37 turns and $48.7; run 6 of "进度归纳" read 84 turns and $121. Runs settled before this change keep the figures they recorded. (Tests: `routines.test.ts` > "gives a run the cost of its own turn and none of the bot's later turns…", "counts what the woken turn set off as follow-on work, and not the bot's turn a reply to it starts…", "counts the bot's turn that reads the result of a run in a sub-session of its own…"; `work-routine.test.ts` > "charges a wake only the turn it woke…". Each fails when its rule (`BotChains.leave`, `BotChains.enters`, the result's chain) is removed.)
- W15. The person's "Test" of the work routine wakes the bot directly with the short message, whatever the signals say, and marks the run as a test. (Tests: `work-routine.test.ts`.)

## State
- W16. State written before this change (a work routine without `beat`, `usage` or run outcomes, an inbox `recent` entry without `at`) loads and works unchanged on the in-memory store and on the Cloudflare SQLite store: the routine behaves as if the board had just changed, and old exchanges are not signals. (Tests: `storage-library-state.test.ts`, `work-routine.test.ts`.)

## Host
- W18. A triage, and any task whose seat ends (a self-review, a finished or stopped sub-session), leaves no process: once the Relay ends its task, the Host forgets the seat and ends its runtime at once (`team.ts` `releaseNow`), rather than leaving it to idle out. A triage still running `ONE_SHOT_DEADLINE_MS.triage` (5 minutes) after its session was created, or a self-review after 30 minutes, has its turn stopped and its runtime ended, once, and is not attached again; the Host then reports the turn `interrupted` (`sub_turn_end`), because the stopped turn's own end may never arrive once its runtime is gone. (Tests: `task-worker.test.ts` > "ends its runtime as soon as its answer is in, so no process stays behind", "stops a triage that runs past its deadline, ends its runtime and tells the Relay, so its run never stays busy", "stops an ended sub-session's running turn and lets its runtime go".)
- W19. A routine's run in a sub-session of its own (a triage, a self-review, a routine with a model, an event run; its Team's operation id is `routine:<chain>`, `routineRunChain`) lives as long as its run. Once the run is done or failed, a running run without a result for `ROUTINE_RUN_TIMEOUT_MS` included, or is no longer kept, the Relay ends the sub-session (`endRoutineSubSessions`, ended by `chain`), so it never stays working however its turn's end was lost. A running run's timeout wakes the routines' timer even when its routine is paused or stopped checking. Found 2026-12-07: four `work` triages stayed 在忙 for days, because a triage stopped at its deadline never reported its end and nothing ended its task. (Tests: `work-routine.test.ts` > "a triage whose end never arrives".)

## Settled messages (coordination gaps design 2)
- W21. A message signals once. The run whose signal names it marks its `recent` entry `signalled`, whatever the triage then decides, so a backoff that starts over never names it again. (Tests: `work-routine.test.ts` > "is a signal once…".)
- W22. A message is settled in any of these cases:
  - it was answered, by `reply_to` or by the final text of the turn it started;
  - a later message from the same sender in the same thread (`root`, the first message of its reply chain) was answered;
  - a later message from the same sender about the same board item (`item`) was answered;
  - the bot wrote to the sender about the same item after it, without `reply_to` (an ack answers nothing).

  This last case marks it answered at send time. (Tests: `work-signals.test.ts` > "is silent once a later message…"; `work-routine.test.ts` > "is settled when a later message…", "is settled when the bot writes to the sender about the same item…".)

- W23. An open item whose assignee is at work is not stale. The assignee may be a sub-session that works, holds background work or has a busy session, or a bot whose session is in a turn. It also counts as at work when it did something within the interval: a step, a report, a turn, or a board write such as a commit link. In the triage's board, a report followed by later work is shown superseded: "latest report (superseded: its assignee is working again)". Found 2026-12-08: two wakes, 5 minutes apart, for item 29 "working, no update for 5 min, latest report 'Interrupted by the user'", while its sub-session was in a turn, pushing commits. (Tests: `work-signals.test.ts` > "an item whose assignee is at work…"; `work-routine.test.ts` > "an item whose assignee is at work", which fails when the rule is removed.)

## Cost of a wake (2026-12-10, item 45)
Measured on the coordinator's work routine and its Claude transcript:
- A triage costs $0.04-0.12 (about 34k tokens on Haiku). Runs 306-312 triaged the same stale item 27 seven times in three hours.
- A wake costs what the woken session's context costs. Run 313's chain (7 turns, 11.4M tokens, ≈$15.32) matches the coordinator's transcript: each turn rewrote its 860k-token context into the cache (1.7M cache-write tokens for the first three calls), because the next input came after the 5-minute cache had expired.
- The daily tally ($2355, $4531, $1323 on 12-07 to 12-09) was mostly not spent. The coordinator's whole transcript priced at the shipped rates came to about $140, $107 and $144 on those days. Claude Code restores a session's `modelUsage` and `total_cost_usd` when it resumes it, so the first result of each new process held every earlier turn's usage. The Controller counted a new runtime's first total whole. The coordinator's runtime was ended and resumed 116 times on 12-08.

- W24. A resumed Claude process reports usage without the totals its session restored. The first result's totals, less that turn's own `usage`, are the restored part, left out of every later report of the process. The restored cost is left out too: the first turn of a resumed process reports no cost of its own, since the native result does not tell it apart. A clear that empties the totals drops what was restored. (Tests: `agent-provider-claude/src/usage.test.ts` > "leaves out the totals a resumed process restored…", "counts a fresh process from its first total…"; the assumption: `usage-reset.native.local.test.ts` > "restores the session totals on resume…", in `pnpm test:native:claude`.)
- W25. A stale item a check named is not a signal again until it changes (any field, report or result: its `updatedAt`). Its assignee's other work is not a change of the item: a bot assignee's every turn would otherwise name it again. The beat keeps the named items (`judged`: key, when the item last changed, the run), only for open items. A triage that fails before deciding gives its items back. (Tests: `work-signals.test.ts` > "is not a signal again once a check named it…"; `work-routine.test.ts` > "an item a triage judged as needing nothing".)
- W26. A wake carries, after the signal and the triage's reason, one line for each item its run named, at most five of 140 characters: the key and title, the status, the assignee ("you", a sub-session's title or a bot's name), the age and the latest report. The woken turn starts from them and need not reread its board. (Tests: protocol `work-routine.test.ts` > "the facts a wake carries"; `work-routine.test.ts` > "wakes the main session with one short message…", "wakes the bot directly…".)
- W27. Under its cost, the work routine shows the bot's daily cap for unattended work (its own, else the account's). The line turns to warning colour at 80 % of the cap. With no cap it says so in warning colour and where to set one. (Tests: `RoutinesList.test.tsx` > "shows the daily cap beside the work routine's cost…".)

### Bounding the coordinator's context (proposal)
The woken turn's cost is the size of the main session's context. One turn after the cache expired costs about context × $3.75/M to write the cache again, plus reads for each tool call: about $3.2 at 860k tokens and $0.75 at 200k. Claude Code compacts only near its window, which is 1M for Opus 5.5. Two parts belong to the product:
1. Compaction at a threshold. A bot's main session on Claude runs with `CLAUDE_CODE_AUTO_COMPACT_WINDOW` (the Claude Code 2.1.335 setting, in tokens) at 200k. The Controller sets it in the environment of the bot's runtime only, never in the person's own sessions. A wake then reads at most about 200k tokens. Not built yet: the adapter has no per-session environment, and the threshold needs a native check that compaction keeps the bot's standing instructions and board.
2. A handoff at a larger bound, when compaction is not enough: the bot starts a fresh main session that reads its predecessor's board, plan and memory. The bots' succession and migration (`bot-migration.md`) already move a bot to a new session; the trigger would be a context size the Controller reports (`contextWindowUsedTokens`).

Open: the Codex, Copilot and pi adapters report `session` totals. Whether a resumed thread's first report includes its past was not checked. If it does, the same over-count applies to them, and their adapters need what W24 does.

## Page
- W17. The Routines tab shows the work routine with its next check and interval, its runs (outcome `skipped`, `triage` or `woke`, reason, ≈ cost) and the cost today and this month, in English and Chinese at 280, 360, 440 px and on a phone. (Tests: `bot-details-panel.spec.ts`, `RoutinesList.test.tsx`.)
- W20. A routine's runs show only under their routine, in the Routines tab's run history; the bot's 子会话 (Sub-sessions) list never lists them, working or ended, so frequent runs cannot crowd the bot's real sub-sessions, and they are not the bot's delegated work in its presence (`bot-presence.md`, P16). (Tests: `task-directory.test.tsx` > "keeps a routine's runs out of its bot's sub-sessions", "counts the sub-sessions working for a bot session".)

Not changed: `BOT_INSTRUCTIONS_VERSION` stays at 19. The base instructions never described the heartbeat (they say nothing of its interval or its message), so bots are not re-sent them.

| Clause | Test(s) that prove it |
|---|---|
| W1 | `work-routine.test.ts` |
| W2 | `work-signals.test.ts`, `work-routine.test.ts` |
| W3 | `work-signals.test.ts`, `work-routine.test.ts` |
| W4 | `work-signals.test.ts`, `work-routine.test.ts` |
| W5 | `work-routine.test.ts` |
| W6 | `work-signals.test.ts`, `work-routine.test.ts` |
| W7 | `work-routine.test.ts` |
| W8 | `work-routine.test.ts`, `sub-session-roles.test.ts`, `task-worker.test.ts` |
| W9 | `task-worker.test.ts`, `work-routine.test.ts` |
| W10 | `work-routine.test.ts` |
| W11 | `work-routine.test.ts` |
| W12 | `bots.test.ts`, `work-routine.test.ts` |
| W13 | `work-routine.test.ts` |
| W14 | `work-signals.test.ts`, `work-routine.test.ts` |
| W15 | `work-routine.test.ts` |
| W16 | `storage-library-state.test.ts`, `work-routine.test.ts` |
| W17 | `bot-details-panel.spec.ts`, `RoutinesList.test.tsx` |
| W18 | `task-worker.test.ts` |
| W19 | `work-routine.test.ts` |
| W20 | `task-directory.test.tsx` |
| W21 | `work-routine.test.ts` |
| W22 | `work-signals.test.ts`, `work-routine.test.ts` |
| W23 | `work-signals.test.ts`, `work-routine.test.ts` |
| W24 | `usage.test.ts` (claude), `usage-reset.native.local.test.ts` |
| W25 | `work-signals.test.ts`, `work-routine.test.ts` |
| W26 | `work-routine.test.ts` (protocol), `work-routine.test.ts` |
| W27 | `RoutinesList.test.tsx` |
| W30 | `routines.test.ts`, `work-routine.test.ts` |
