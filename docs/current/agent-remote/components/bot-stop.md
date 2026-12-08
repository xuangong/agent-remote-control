# Stop everything a bot runs
Module: `agent-relay-core/src/bot-stop.ts` (`stopBot`, `confirmStop`, `staffLine`; pure, inside one change), `bot-calls.ts` (`stopAll`, `personStopAll`, `stopReport`), `teams.ts` (the chain action and the Host calls); `agent-remote-protocol/src/team.ts` (`TeamMember.stopAll`, `BotStop`, `TeamInbox.stops`, `stop_all`, `stop_report`), `chains.ts` (`ChainAction` `stop_all`), `task.ts` (`stoppedText`, the `stopped` input); the Host: `agent-controller/src/team.ts` (`TeamRuntime.stopAll`), `bot-tools.ts` (the `stop_all` tool); the port: `agent-provider-sdk` `AgentSession.stopBackground`, `agent-session-runtime` (`AgentManager.stopBackground`, `SessionWireAgent`), `agent-provider-claude/src/session.ts` (`stopBackground` by `stopTask`); the page: `agent-remote-lab/src/features/chats/BotActions.tsx`. Design: `docs/superpowers/specs/2026-12-08-coordination-gaps-design.md` section 1.

| Clauses | Gaps when written | Closed by a test | Not tested, with the reason |
|---:|---:|---:|---:|
| 8 | 0 | 8 | 0 |

- S1. One stop, per bot it covers:
  - withdraws what was queued for the bot's main session and its live sub-sessions, but never the person's own words (`[The person …]`);
  - marks the main session and each live sub-session `stopAll`;
  - pauses their active goals;
  - fails the bot's routine runs that wait or run, with reason `stopped`, and ends their sub-sessions.

  Sub-sessions are not ended; they stay idle with their context. Routines are not paused. (Tests: relay-core `bot-stop.test.ts` > "stops the bot's turn…", "fails the bot's routine runs…".)
- S2. The person stops a bot from its header menu (`Stop everything…` / `全部停止…`) after a confirm sheet. When the bot has staff, the sheet offers "Also stop its staff (N)". With staff, the stop covers the bot and the bots below it, depth first, at most 50, each with its own record. (Tests: `bot-stop.test.ts` > "covers the staff below the bot…", "the line of bots one stop covers"; lab `BotActions.stop.test.tsx`.)
- S3. A bot's `stop_all` tool covers the bot itself, or a bot below it in its chief line named with `bot`, and with `staff` that bot's staff. Any other bot is refused, and a sub-session stops nothing. A bot that stops itself keeps the turn it asks in (`turn: false`). (Tests: `bot-stop.test.ts` > "lets a bot stop itself…".)
- S4. The Host carries out each `stopAll` once per `at`. It cancels a running turn unless `turn` is false, and a turn the agent cannot cancel is reported as not stopped. It then stops the session's background work (`stopBackground`) and reports `stop_report` with whether it cancelled a turn and how many tasks it stopped. (Tests: controller `task-worker.test.ts` > "stops everything the person stops…".)
- S5. Claude Code stops each background task by its id (`Query.stopTask`), never its housekeeping (ambient) ones. An adapter without the port stops none and reports 0. (Tests: provider-claude `session.test.ts` > "stopping background work".)
- S6. The bot keeps its last 10 stops (`TeamInbox.stops`): who stopped it, the reason, what the Relay asked (turns, sub-sessions, routine runs, messages withdrawn, seats), and what Hosts confirmed (seats, turns, tasks). A report of another stop counts nothing. (Tests: `bot-stop.test.ts` > "counts what each Host confirms…"; controller `task-worker.test.ts`.)
- S7. Each stopped bot reads one line, `[Stopped · by … · 1 turn, 2 sub-sessions, … · reason]`, with its next input. It is held like an ack, so it starts no turn by itself, and it parses as the `stopped` input. (Tests: `bot-stop.test.ts` > "stops the bot's turn…".)
- S8. The page says what stopped: "Stopped: N turns, N sub-sessions, N routine runs; N messages withdrawn." in English and Chinese. (Tests: `BotActions.stop.test.tsx`.)

E2E: `packages/agent-e2e/flows/e38-stop-everything.e2e.ts` (E38).
