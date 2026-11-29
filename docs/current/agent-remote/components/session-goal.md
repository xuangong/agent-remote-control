# The session goal
Module: `agent-provider-sdk/src/observation.ts` (`AgentSessionGoal`, `AgentGoalRequest`, `runtimeInfo.goal`) and `agent-remote-protocol/src/snapshot.ts`; a bot's goal on a sub-session: `agent-remote-protocol/src/task.ts` (`TaskGoal`), `agent-relay-core/src/sub-goal.ts` and `tasks.ts`, `agent-controller/src/bot-tools.ts` and `team.ts`, `agent-session-runtime/src/agent-manager.ts` (`setGoal`, `setGoalOverlay`); the adapters: `agent-provider-claude/src/goal.ts` and `agent-provider-codex/src/goal.ts`; the words: `agent-client/src/presentation/session-goal.ts`; the page: `agent-client-web/src/react/items/SessionGoalLine.tsx`, `agent-remote-lab/src/conversation/assistant/TileHeader.tsx`; tests: those files' neighbours, `session-goal-pinned.spec.ts`, and flow E22.

| Clauses | Gaps when written | Closed by a test | Not tested, with the reason |
|---:|---:|---:|---:|
| 16 | 0 | 16 | 0 |

## Purpose
- G1. A session can work toward a goal its CLI keeps (`/goal`). The adapter reports what the CLI's own record says as `runtimeInfo.goal` (objective, status, and the iterations, tokens, time, budget, last reason and times the CLI keeps, none it does not). Every other layer only carries and shows it; native interpretation stays in the adapter. (Tests: `session-goal.test.ts` in the protocol, `goal.test.ts` of each adapter.)
- G2. The goal is the person's. It is set by the person's own `/goal` command: the Claude Code command runs as typed, and the Codex command calls `thread/goal/set`, `get` and `clear` with `origin: user`. A bot has no goal tool for its own session; it sets goals only on its sub-sessions (G10). (Tests: Claude `session-goal.test.ts` > "reaches Claude Code as the person typed it"; Codex `session-goal.test.ts` > "sets the objective as the person's own goal".)

## Guarantees
- G3. Claude Code: the goal is read from the `goal_status` rows of the session's transcript, which hold it live, after a reopen and in history; the SDK's `active_goal` message reaches only a remote session and is not read. A set row opens it, each row after it is one check (not met with the evaluator's reason, met, or impossible), a closing sentinel row clears it. The transcript is read again only from the bytes appended, at the records a goal's turn leaves and at the turn's end, and only once the session has or has been sent a goal. (Tests: `goal.test.ts`, `session-goal.test.ts`; native: `native-goal.local.test.ts`.)
- G4. Codex: the goal is read with `thread/goal/get` when a thread opens again, and follows `thread/goal/updated` and `thread/goal/cleared` of its own thread; a notification that arrives while the stored goal is being read wins. Timestamps are seconds in Codex and milliseconds here. (Tests: `session-goal.test.ts`, `goal.test.ts`; native: `native-goal.local.test.ts`.)
- G5. The adapter says what the person can do to the goal now (`actions`: clear, pause, resume, each a command of the session's directory and its arguments). Both CLIs take `clear`; Codex also takes `pause` and `resume`. A running turn does not stop them: `/goal` is the one command that runs while a turn runs (Claude Code takes it into its native queue). (Tests: both `session-goal.test.ts`.)
- G6. The page pins the goal as one line above the conversation, with the team page line: its objective, where it stands and the figures that exist, and the offered actions as buttons. It keeps one height in every state (a long objective is cut), moves no entry when it changes or goes, and only reads while the session cannot be changed. A tile badges it with the status. (Tests: `SessionGoalLine.test.tsx`, `AgentTimeline.goal.test.tsx`, `SessionWorkbench.goal.test.tsx`, `session-goal-pinned.spec.ts` at desktop and phone width, E22.)
- G7. A page opened later reads the goal the session reports; a goal cleared is gone after a reload. (Tests: E22.)

## Errors and refusals
- G8. An action the CLI refuses shows "The goal could not be changed." in the line until the CLI reports the goal again. A read-only session offers no goal action, and a Codex session in read-only access refuses the command. (Tests: `SessionGoalLine.test.tsx`, `SessionWorkbench.goal.test.tsx`.)
- G9. A Codex without goals, or one that does not answer `thread/goal/get`, leaves the session without a goal; an objective over 4,096 characters, and `/goal edit` without an objective, are refused before any request. (Tests: Codex `goal.test.ts`, `session-goal.test.ts`.)

## A bot's goal on its own sub-session
- G10. A bot sets, pauses, resumes and clears a goal only on its own sub-sessions, and only from its main session (`set_sub_session_goal`, `pause_sub_session_goal`, `clear_sub_session_goal`, or `goal` in `create_sub_session`). A sub-session has no such tool (it has `update_goal` to report on its own goal), another bot gets "None of your sub-sessions has that id or name", a session that is no bot is refused, and the goal of an ended sub-session does not change. (Tests: `sub-goal-calls.test.ts` > "is refused from a sub-session…", `bot-tools.test.ts` > "the goal tools", E24.)
- G11. The owner reads the goal in `get_sub_session_status` (objective, status, mechanism, iterations, tokens used, budget and cap, last reason) and, for every bot it lists, the goal that bot's main session works toward in `list_bots` (the Controller reads it from the session's `runtimeInfo.goal` on its own Host; none for a bot on another Host). `read_sub_session` is unchanged. (Tests: `sub-goal-calls.test.ts` > "starts with the sub-session…" and "the goal of a bot's main session", `bot-tools.test.ts` > "shows in list_bots…", E24.)
- G12. A Codex sub-session keeps the goal itself: the Relay records the ask with a revision, the Controller applies each revision once (`thread/goal/set` with `origin: automatic` and the token budget, then pause, resume or clear as the Relay asks), and the CLI works toward the goal by itself. A CLI that cannot take it ends the goal as blocked with its reason; a stopped sub-session's goal is cleared in the CLI. At the end of each turn the Controller sends where the CLI's goal stands, which the Relay mirrors. (Tests: `session-goal.test.ts` of the Codex adapter > "a goal a program sets…", `task-worker.test.ts` > "the goal of a sub-session on this Host", `sub-goal-calls.test.ts` > "a goal on a Codex sub-session", `native-goal.local.test.ts` > "an automatic origin", E24.)
- G13. Any other agent (Claude Code, Copilot, OpenCode, pi) gets the loop modeled on Codex's: the Relay sends one framed "Goal turn N" input after each turn that leaves the goal active, and the sub-session ends it with `update_goal` (complete with a reason; blocked with the blocker). Blocked is enforced by counting: a report is taken only when the session made it in three goal turns in a row (the sameness of the blocker is the session's word, instructed in the frame), and a goal turn without a report starts the count again. The loop also stops after three goal turns in a row that called no tool (no progress), on a failed turn (blocked), when its own token budget or cost cap is used, after 100 turns, and when its bot clears or pauses it; an interrupted turn pauses it. (Tests: `sub-goal.test.ts`, `sub-goal-calls.test.ts` > "a goal on a sub-session that keeps no goal of its own", `chain-turns.test.ts` > "what a turn reports for the goal", E24.)
- G14. The turns of a goal are unattended usage of the bot that set it, in a chain of the cause `goal`: they count in the account's ledger and caps. When the account's budget or pause, the person's absence or the provider's usage window stops unattended work, the goal ends as budget limited or usage limited (and a Codex goal is paused in the CLI). (Tests: `sub-goal-calls.test.ts` > "counts its turns as unattended usage…", > "is paused for the CLI when unattended work must stop", `unattended.test.ts`.)
- G15. The owner hears of a goal once, when it ends: the result of that turn carries the goal's outcome (complete, blocked, budget limited, usage limited) with its reason and figures; the turns in between tell it nothing. (Tests: `sub-goal-calls.test.ts` > "sends one continuation…", "is met when the sub-session says so", E24.)
- G16. The goal of a loop shows as the sub-session's own `runtimeInfo.goal`, over the CLI's, so the line and the tile badge read it as a native one; it offers the person no action, because the sub-session's owner holds it. (Tests: `agent-manager.goal.test.ts`, `task-worker.test.ts` > "shows the Relay's loop goal…", E24.)

Stored state: the goal, its revision and the chain cause `goal` are optional additions, so a state saved before them loads unchanged (`agent-relay-cloudflare/test/storage-previous-goal-state.test.ts`).

| Clause | Test(s) that prove it |
|---|---|
| G1 | `session-goal.test.ts` (protocol), Claude and Codex `goal.test.ts` |
| G2 | Claude and Codex `session-goal.test.ts` |
| G3 | Claude `goal.test.ts`, `session-goal.test.ts`, `native-goal.local.test.ts` |
| G4 | Codex `goal.test.ts`, `session-goal.test.ts`, `native-goal.local.test.ts` |
| G5 | Claude and Codex `session-goal.test.ts` |
| G6 | `session-goal.test.ts` (client), `SessionGoalLine.test.tsx`, `AgentTimeline.goal.test.tsx`, `SessionWorkbench.goal.test.tsx`, `session-goal-pinned.spec.ts`, `e21` |
| G7 | `e21` |
| G8 | `SessionGoalLine.test.tsx`, `SessionWorkbench.goal.test.tsx` |
| G9 | Codex `goal.test.ts`, `session-goal.test.ts` |
| G10 | `sub-goal-calls.test.ts`, `bot-tools.test.ts`, `e24` |
| G11 | `sub-goal-calls.test.ts`, `bot-tools.test.ts`, `e24` |
| G12 | Codex `session-goal.test.ts`, `task-worker.test.ts`, `sub-goal-calls.test.ts`, `native-goal.local.test.ts`, `e24` |
| G13 | `sub-goal.test.ts`, `sub-goal-calls.test.ts`, `chain-turns.test.ts`, `e24` |
| G14 | `sub-goal-calls.test.ts`, `unattended.test.ts` |
| G15 | `sub-goal-calls.test.ts`, `e24` |
| G16 | `agent-manager.goal.test.ts`, `task-worker.test.ts`, `e24` |
