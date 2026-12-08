# Sub-session results that always arrive
Module: `agent-provider-claude/src/session.ts` (`adoptNativeTurn`: a turn Claude Code starts itself); `agent-controller/src/session-core/chain-turns.ts` (the cause of such a turn, the background count at a turn's end), `session-core/background-watch.ts` (the backstop; pure, with ports), `bot-tools.ts` (`sub_turn_end.background`, `backgroundEnded`); `agent-remote-protocol/src/task.ts` (`TeamTask.background`, `SUB_BACKGROUND_MAX_MS`, `SUB_BACKGROUND_NUDGE_MS`, `taskView`), `team.ts` (`sub_background`); `agent-relay-core/src/tasks.ts` (`turnEnded`, `backgroundEnded`), `routines.ts` (W3 skips such a sub-session). Design: `docs/superpowers/specs/2026-12-08-coordination-gaps-design.md` section 5.

| Clauses | Gaps when written | Closed by a test | Not tested, with the reason |
|---:|---:|---:|---:|
| 7 | 0 | 7 | 0 |

The cause found on 2026-12-08: a sub-session started a background command (a Monitor, `run_in_background`), and its turn ended. When the command finished, Claude Code woke the session itself, a turn with no input of ours. The adapter skipped that turn's result because the result named no turn of its own. So no turn end reached the Controller, no `sub_turn_end` was sent, and the answer the sub-session wrote never reached its bot, which saw it idle for 76 minutes. The same lost turn follows every finished subagent: Claude Code wakes the session then too.

- R1. A turn Claude Code starts itself, while no turn of ours runs, is a turn. Its first main-thread reply (a non-synthetic assistant message or a stream event) opens it. If it gives nothing else, its result opens it. Its result closes it with `turn_completed`, `turn_failed` or `turn_canceled`. A subagent's reply opens none, and one result never makes two turns. (Tests: `session.test.ts` > "a turn Claude Code starts itself"; on the real CLI, `provider.local.test.ts` > "reports the turn Claude Code starts itself when a background command it ran finishes…" fails on the adapter before this change, and "streams multiple turns…" now reads the wake after a subagent.)
- R2. The Controller reports such a turn like any other. A sub-session's turn sends `sub_turn_end`, and its result reaches its bot. The cause is that of the last input, but a framed cause loses `answers` and `asked`, so the turn answers no message again. (Tests: `chain-turns.test.ts` > "reports a turn without input with the framed cause…".)
- R3. A finished turn that leaves background work running (the agent's `activeChildren`: background commands, subagents, session crons) reports how much (`background`). The Relay then holds the sub-session as working (`TeamTask.background`, shown as `working` by `taskView`). The result starts "[N background tasks still running; the result follows when they end]". The work routine signals no result of such a sub-session (W3). (Tests: `chain-turns.test.ts` > "reports the background work…"; relay-core `sub-background.test.ts` > "is shown working…".)
- R4. The next turn that ends with nothing in the background clears it, and its result goes to the bot as usual. (Tests: `sub-background.test.ts` > "is idle again with its next turn's result…".)
- R5. Backstop: if the agent counts no background work for a minute (`SUB_BACKGROUND_NUDGE_MS`, read every 15 s) and no turn has started, the Host reports `sub_background: quiet`. The Relay then gives the sub-session one framed input telling it to deliver its result, and clears the mark. A turn that starts stops the watch. A count the agent cannot read is taken as work still running. (Tests: `background-watch.test.ts`, `chain-turns.test.ts` > "stops watching when the agent starts a turn itself…", `sub-background.test.ts` > "is told to deliver its result…".)
- R6. Bound: after two hours (`SUB_BACKGROUND_MAX_MS`) with work still running, the Host reports `expired`. The sub-session is idle, and its bot is told that the work still runs and that it will not be woken for it. (Tests: `background-watch.test.ts` > "says expired after two hours", `sub-background.test.ts` > "is idle after two hours…".)
- R7. A report for a sub-session with no background mark changes nothing. Only a worker seat reports, because a bot's main session has no one to tell. (Tests: `sub-background.test.ts` > "ignores a report…".)

Not built: an E2E flow with the scripted provider, and a conformance case per provider. The scripted provider can neither start a turn itself nor count background work. Codex, Copilot, OpenCode and pi were not checked for the same loss.

| Clause | Test(s) that prove it |
|---|---|
| R1 | `session.test.ts`, `provider.local.test.ts` |
| R2 | `chain-turns.test.ts` |
| R3 | `chain-turns.test.ts`, `sub-background.test.ts` |
| R4 | `sub-background.test.ts` |
| R5 | `background-watch.test.ts`, `chain-turns.test.ts`, `sub-background.test.ts` |
| R6 | `background-watch.test.ts`, `sub-background.test.ts` |
| R7 | `sub-background.test.ts` |
