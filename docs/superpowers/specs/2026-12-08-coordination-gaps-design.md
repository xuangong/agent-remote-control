# Coordination gaps: stop, quiet routines, tiered memory, urgent messages, results that arrive, event routines

Status: approved by the owner 2026-12-08 (answers in section 10). Branch `feat/coordination-gaps`, one release.
Extends: [bots design](2026-11-23-bots-design.md), [routines and budget](2026-11-28-routines-and-budget-design.md) (sections 5, 16, 17),
[shared memory and skills](2026-11-29-shared-memory-and-skills-design.md). Component clauses: `docs/current/agent-remote/components/`.

Reference model: xAI's Grok bot. One front bot talks and coordinates; executors work in the background; a shared to-do queue (our
board); priority messages; tiered memory; routines that say nothing when there is nothing to do. We already have the front bot, the
executors (sub-sessions), the queue (board), routines and webhooks. Six gaps remain, and they are closed together because they share
two mechanisms: **the wake** (what is allowed to start a turn of a bot) and **the stop** (what ends everything a bot started).

## 0. Principles

1. **Only a real need starts a turn.** These things start a turn: the person, an urgent message, a sub-session result, and a routine
   or event that a check without a model found worth it. Anything else waits for a turn that happens anyway.
2. **One stop covers everything a bot started.** That means its own turn, its sub-sessions, their native subagents and background
   commands, and its routine runs. Optionally it also covers its staff bots. The audit records what was actually stopped, as the
   Host reports it, not what was asked.
3. **The prompt carries only what every turn needs.** Memory that is not the profile is found on request (`recall`), never injected.
4. **Fix losses at the root.** A turn the native CLI starts on its own is a turn. The adapter reports it like any other.
5. **No migration layer** (owner, 2026-11-24 and 2026-12-08). Old data loads into the new shape or is dropped.

## 1. Stop everything

### Behaviour
- **Owner action.** "Stop everything" / "全部停止" sits in the bot's header menu (the card menu built in
  `features/chats/BotActions.tsx` `cardActions`), the item above Sleep.
  - A confirm sheet names what will stop: "1 turn, 3 sub-sessions, 2 subagents" / "1 个回合、3 个子会话、2 个子代理".
  - It has one checkbox: "Also stop its staff (4)" / "同时停止它的下属 (4)". This is shown only when the bot has staff.
- **Bot tool `stop_all({ bot?, include_staff?, reason })`.**
  - `bot` defaults to the caller. A bot may stop itself or any bot below it in its chief line (Q4), nothing else.
    Anything else answers `forbidden`.
  - When a bot stops itself, its own current turn is not cancelled under it. The tool returns, and the description tells it to end
    the turn.
  - A sub-session has no such tool. It cannot stop its owner.
- **What one stop does, per bot it covers** (Relay `stop_all` in a new `bot-stop.ts`, reusing `stopInTeams` in `audit.ts`):
  1. **Withdraws queued input.** It withdraws the input that bots, routines and events queued for the bot's main session and its
     sub-sessions. The person's own queued input is never withdrawn.
  2. **Interrupts the bot's main turn.** It sets `member.interrupt` on that turn. The Controller cancels it (`team.ts` `interrupt`).
  3. **Stops every live sub-session the bot owns.**
     - Its running turn is interrupted.
     - Its goal is paused (`want: paused`, reason "stopped").
     - Its background commands and subagents are stopped.
     - It stays idle with its context, as the audit's chain stop leaves it.
     - It is not ended, so the work can be resumed by message.
  4. **Ends the bot's routine runs that are `waiting` or `running`.** They are marked `failed (stopped)`, and their sub-sessions are
     ended (`endRoutineSubSessions`). Routines are **not** paused: pausing is the separate switch.
  5. **Stops background work and native subagents** of the main session and of every sub-session (see "Native" below).
  6. **With staff:** repeats 1 to 5 for each staff bot, depth first, at most 50 bots in one stop. Each bot gets its own audit line.
- **Audit.**
  - One chain record with `cause: 'stop'`, who stopped, the reason, and the bots covered.
  - A quiet line in each stopped bot's conversation: "Stopped by <the person|bot name>: 1 turn, 3 sub-sessions, 2 background tasks,
    4 messages withdrawn" / "已由 … 停止：1 个回合、3 个子会话、2 个后台任务、撤回 4 条消息".
  - The counts are the ones the Host **confirmed**.
  - A Host that is offline or has not confirmed within 15 s shows "not confirmed: <computer> offline". When it returns, the stop is
    applied, because `interrupt` is durable state.

### Native
- A new optional port, `AgentSession.stopBackground?(): Promise<{ tasks: number; subagents: number }>`, in the provider SDK.
- **Claude:** call `Query.stopTask(id)` for each live, non-ambient task id. The ids come from `background_tasks_changed`, so the
  adapter keeps the ids rather than only the count. In-turn subagents stop with the turn's `interrupt()`.
- **Codex, Copilot, OpenCode, pi, DSH:** turn cancel only. A provider without the port reports `0` and the line says
  "background work: not supported by <agent>".
- The Controller's `stop` command runs per seat: cancel the turn if it is not idle, call `stopBackground`, then report
  `{ seat, turn: boolean, tasks, subagents }` to the Relay (`stop_report`).

### Protocol and limits
- `ChainAction` gains `{ action: 'stop_all', botId, staff?: boolean, reason? }`.
- `TeamHostCall` gains `stop_all` (the tool) and `stop_report`.
- The Controller advertises the capability `stopAll`. A Host without it gets the turn cancels only, and the line says so.
- The confirm sheet's counts come from the Teams the page already holds: P16's `delegated` counts plus queued input.

### Tests
- **Unit (relay-core, `bot-stop.test.ts`):** what is withdrawn and kept (the person's input); goals paused, not ended; routine runs
  failed and their sub-sessions ended; the staff walk and its 50 cap; `forbidden` outside the chief line; a self-stop keeps its own
  turn; audit counts merge Host reports, and an unconfirmed Host is shown as such.
- **Unit (provider-claude):** `stopBackground` stops each live task id and skips ambient ones (recorded native fixture).
- **Unit (controller):** the `stop` command per seat, with stubs.
- **Component:** the menu item and confirm sheet, en and zh, at 360 px and on desktop.
- **E2E flow E38 "stop everything":** a scripted bot with two working sub-sessions and one background task. Stop from the header
  menu, then check that all three end and the audit line shows the counts.
- **Native assumption check (`test:native:claude`):** `stopTask` on a `run_in_background` sleep emits `task_notification` `stopped`.

## 2. Quiet routines

### What went wrong on 2026-12-08
- `work-signals.ts` W4 treats a hop-1 message as unanswered unless `recent[].answered` is set. That mark is set only by a reply that
  names the message (`reply_to`), or by the turn's final text that the message started.
- A later exchange settles the matter in two cases, and in neither is the earlier message marked:
  - the sender sends a second message and the bot answers that one;
  - the bot writes to the sender about the same item without `reply_to`.
- So a 67-minute "not answered" wake fired for a settled message.
- The `checkedAt` window was meant to signal each message once. It is not a per-message mark: a message that arrived between two
  checks can signal again after a reset of the backoff.

### Behaviour
- **Message `m` from sender `S` is settled** when any of these holds. Only an unsettled hop-1 message is a signal.
  - (a) `m` was answered: `reply_to`, or the final text of the turn it started.
  - (b) `m` is an ack. This is unchanged: an ack has no `at`.
  - (c) A later message from `S` in the same thread was answered. The thread is the reply chain's root id.
  - (d) A later message from `S` about the same board item was answered.
  - (e) The bot sent `S` a non-ack message about the same item, or in the same thread, after `m` arrived.
- **One signal per message.** A message that signalled once is marked `signalled` on its `recent` entry, and never signals again.
  This replaces the `checkedAt` comparison for messages; sub-session results keep the `checkedAt` window.
- **A triage that does not call `wake_main` ends with nothing reaching the bot.** This is W9, kept. Its prompt also gets the
  settled-or-not facts of each signalled message, so it can see the context.
- **Quiet fallback.** A provider without read-only sessions is woken directly. That now happens only on a signal that survives (a)
  to (e), unchanged otherwise.

### Protocol and data
- `TeamInbox.recent[]` gains `root` (message id), `item?` (board key) and `signalled?: true`.
- The bot's outgoing messages to a sender mark (e) through the existing `inboxes.answered` path, which is extended to take an item or
  a root.
- Entries saved before this change lack `root`. They count as their own root and are never signalled again, so old exchanges stay
  quiet. That is the same rule as W16.

### Tests
- **Unit (`work-signals.test.ts`):** one case per settle rule (a) to (e), including the 2026-12-08 sequence as a fixture: message,
  a later message on the same item, an answer, then a check after 67 min, and no signal. One signal per message across backoff
  resets.
- **Unit (`work-routine.test.ts`):** a triage that calls nothing leaves the inbox untouched.
- **Contract:** `recent` with and without the new fields loads on the in-memory store and the Cloudflare SQLite store (the
  previous-state test).

## 3. Tiered memory with recall

### Tiers
| Tier | What | Injected | Limits | Expiry |
|---|---|---|---|---|
| `profile` | Who the bot is for, lasting rules, the person's stated preferences | Every turn, in the standing instructions | Hard cap: 24 entries and 4,000 characters in total; each entry at most 300 characters | Never |
| `log` | Dated record: decisions, what was done, outcomes | Never | 500 entries of at most 300 characters; the oldest are dropped first (FIFO) | Dropped by count |
| `note` | Short-lived working context | Never | 100 entries of at most 300 characters | `days` 1 to 30, default 7; dropped when expired unless promoted |

- **`remember({ text, tier?, days?, replace? })`.**
  - `tier` defaults to `note`. Defaulting to the cheap tier keeps the prompt small. The description says: use `profile` only for what
    every turn needs.
  - `days` applies to notes only.
  - Promoting an entry is `remember` with `replace: <id>` and a new `tier`. The entry keeps its id and gets a new date.
  - A profile write past the cap is refused with "Your profile holds 24 entries / 4,000 characters; forget or demote one first".
  - `forget(ref)` works on any tier.
- **`recall({ query, tier?, about?, limit? })`.**
  - It searches the bot's own tiers, and with `about: 'person'` or `'both'` the person's tiers too.
  - Matching is case-folded and token based, ranked by tokens matched and then by date. There are no embeddings.
  - `limit` defaults to 20, with at most 50.
  - It answers `{ id, tier, at, expiresAt?, text }` per entry. Expired notes are never returned.
- **The person's facts get the same tiers.**
  - `remember_about_person({ text, tier?, days?, replace? })` and `forget_about_person`.
  - The person's profile cap is 24 entries and 4,000 characters, with log 200 and note 50.
  - Settings > About you lists the profile and, folded below it, the log and the notes, with the same remove action.
- **Standing instructions** inject the profile only: the bot's profile and the person's profile. The digests in `inbox.told` cover
  only profile entries, so a log or note write never sends a "standing-update" message. `BOT_INSTRUCTIONS_VERSION` goes to 23,
  because the base text now explains the tiers and `recall`.
- **Self-review** (`via: 'review'`) writes the profile as before, within its caps; past them its write is rejected like any other.

### Storage and old data
- The profile stays where memory is today: `bots.members[*].memory` for the bot and `AccountLibrary.about` for the person.
- `BotFact` gains `tier?` (absent means profile), `at` and `expiresAt?`.
- Log and note entries live in the bot's inbox record (`TeamInbox.memory: { log, notes }`, at most about 180 KB in a 2 MiB Team
  record) and in the account library for the person.
- Old memory of up to 50 facts loads as profile.
  - Entries past the cap (24 entries or 4,000 characters, in stored order) move to the log tier, dated when they were stored (or at
    load when they carry no date). Nothing is dropped, so `recall` still finds them.
  - The same holds for the person's facts (30 today) and for a profile write by the person in Settings past the cap.

### Tests
- **Unit (`bot-memory.test.ts`, parametrised over bot and person):** tiers, caps, FIFO log, note expiry with an injected clock,
  promotion, refusal past the cap, `recall` ranking, limits 20/50, and expired notes not returned.
- **Unit (protocol `bots.test.ts`):** the instructions contain the profile only, and the hash ignores log and note writes.
- **Contract:** fixtures `memory.v1.json` and the new `memory-tiers.v1.json` for the tool arguments and the stored shape.
- **Previous-state load test:** 50 old facts give 24 profile entries and 26 log entries.

## 4. Urgent messages

### Behaviour
- **`message({ ..., priority?: 'urgent' | 'normal' })`.**
  - The default is `normal`.
  - `status` `needs_input`, `done` or `failed` defaults to `urgent`.
  - `ack` is unchanged: it never starts a turn, and `priority` is ignored on it.
- **Urgent.**
  - It starts a turn of an idle receiver now. That includes binding a dormant one, as delivery does today.
  - It never interrupts a running turn.
  - It is ordered ahead of every other queued input except the person's. The order becomes: the person (0), urgent (1), sub-session
    results and other task updates (2), normal messages and routine runs (3). This is in `taskUpdatePriority`, `team.ts`.
  - `wake_main`, a sub-session's result and a stop's audit line are urgent by construction.
  - The description says urgent is for requests, handoffs and stops.
- **Normal.** It waits for the receiver's next turn. It is held like an ack (`withoutHeldAcks` becomes `withoutHeldInput`) until
  one of these happens, and then joins that input:
  - another input is queued for the same seat;
  - **or 30 minutes have passed** (`NORMAL_HOLD_MAX_MS`).

  The bound is my addition: without it a normal message to an idle bot with no routine could wait forever. See question Q1.
- **Paused bots** hold both priorities, as today. A pause is the person's decision.
- **Limit.** At most 10 urgent messages an hour from one sender to one receiver; beyond that the message goes as normal and the
  result says `{ outcome: 'delivered', priority: 'normal', reason: 'urgent limit' }`.

### Protocol
- `TeamMessage.priority?: 'urgent'`, where absent means normal.
- `bot_message.priority`.
- The receiver's frame shows `· urgent` / `· 紧急` in `[Message from …]`.
- The Controller advertises `priority`. A Relay talking to a Controller without it delivers everything as today, which is the urgent
  behaviour.

### Tests
- **Unit (relay-core):** the defaults by status; the hold and its release by another input and by the 30-minute bound (injected
  clock); the urgent limit and its downgrade.
- **Unit (controller):** the order of mixed queues.
- **Integration with a real transport** (the Controller's `TeamCoordinator` against the real broker, `botsHarness` in `task-worker.test.ts`):
  an urgent message to an idle scripted bot starts a turn within one poll, a normal one does not, and an urgent one queued behind
  normal ones is delivered first.
- **E2E flow E37:** bot A asks bot B urgently, B answers, and A's progress note stays held until B's next turn.

## 5. Sub-session results always arrive

### Root cause (found in code; to be confirmed by a native assumption check before the fix)
1. The Claude Code CLI starts a turn on its own when a background task settles after the turn ended. It enqueues a
   `task-notification` input (SDK `SDKUserMessage` origin `task-notification`) and drains it.
2. The adapter does not treat that as a turn. In `agent-provider-claude/src/session.ts` `consume()`, a `result` whose
   `user_message_uuid` is not the adapter's own `turnId` is skipped (about l.768), and so is any `result` while `turnId` is unset
   (about l.786). So no `turn_started` and no `turn_completed` is emitted.
3. As a result, `watchChainTurns` (Controller `session-core/attachment.ts`) never sees the turn end, and `sub_turn_end` is never
   sent. The sub-session's answer, written after its Monitor or background command ended, never reaches its owner.
4. Meanwhile the first turn's end had already reported the sub-session `idle` with a result written before the work was done.

### Behaviour
- **The adapter adopts a self-started turn.**
  - While no turn is open, native activity on the main thread opens a turn with `origin: 'native'`: a `user` record of origin
    `task-notification` or another queued kind, or `session_state_changed: running`.
  - The turn's `result` closes it, with the normal `turn_completed`, `turn_failed` or `turn_canceled`.
  - This is one rule in `consume()`, not a special case per tool, so a fired session cron is covered too.
- **The Controller treats an adopted turn like any other.**
  - A worker seat sends `sub_turn_end`, and its result is delivered to the owner as `[Sub-session … · result]` (urgent, section 4).
  - The main session of a bot is the same: its turn ends and the turn's watchers run.
- **An end with work still pending says so.**
  - When a worker's turn ends while the native evidence reports `activeChildren > 0`, the turn end carries `background: n`.
  - The owner's input then says "idle, 1 background task still running; its result follows" / "空闲，1 个后台任务仍在运行，结果稍后送达".
  - The sub-session's state is `working (background)`, not `idle`, in presence (P16 counts it) and in the work routine (W3 does
    not signal it).
- **Backstop.**
  - If the background count drops to 0 and no turn starts within 60 s, the Controller queues one framed input to the sub-session:
    "[Background work finished] Deliver your result now." / "[后台工作已结束] 请现在提交结果。"
  - This covers a CLI that does not start the turn itself (the native check decides which path is primary on each CLI version).
- **Bounds.**
  - A sub-session is held as `working (background)` for at most 2 hours after its turn ended.
  - After that it is reported idle with "background work still running after 2 h". A persistent Monitor cannot keep it busy forever.
  - Stop everything (section 1) stops that work.

### Protocol
- `AgentEvent` `turn_started` gains `origin?: 'native'`.
- `sub_turn_end` gains `background?: number`.
- The task state gains `background?: { since, tasks }` for the presence and signals.

### Tests
- **Unit (provider-claude):** recorded native message sequences as fixtures in `agent-remote-fixtures/transcripts`.
  - The test is written first and fails today: turn, `background_tasks_changed [1]`, result, `task_notification`, user
    task-notification, assistant, result. The adoption must emit `turn_started` and `turn_completed`.
  - A fired cron turn behaves the same.
  - Two results for one adopted turn produce one end.
- **Unit (controller):** `sub_turn_end` for an adopted turn; `background` on an end with tasks pending; the 60 s backstop and the
  2 h bound with fake timers.
- **Provider conformance kit:** a new case, "a turn the runtime starts itself is reported". It is declared per provider. Codex,
  Copilot, OpenCode and pi state `supported` or `not applicable` after their own check.
- **Native assumption check (`test:native:claude`):** `run_in_background: sleep 20` in a turn that ends, and the CLI starts a turn
  within 30 s of the task finishing. It records which path holds.
- **E2E flow E39:** a scripted provider whose sub-session ends its turn with one background task, then self-starts a turn. The owner
  receives the result.

## 6. Event-triggered routines

### Sources
The `event` schedule kind exists, with one source: a secret webhook URL (`routines.ts` `receive`, `gateway.ts` `handleHook`).
It gains `source`:

| `source` | Detected by | Filter (checked without a model) | Payload given to the run |
|---|---|---|---|
| `webhook` (today) | `POST` to the routine's URL | none | the body, up to 8 KB, fenced as data |
| `webhook` with `signed: true` | as above, plus `X-Arc-Signature: sha256=HMAC(secret, timestamp + "." + body)` and `X-Arc-Timestamp` within 5 minutes; otherwise 401, counting nothing | none | as above |
| `git_push` | the Controller of `hostId`, `git ls-remote --heads <remote>` in `folder` at most once a minute per remote, deduplicated across routines, using the folder's own git access (as the move check does, `folder-repository.ts`); **or** a GitHub `push` webhook to the routine's URL | `branches`: globs, at most 10 | repository, branch, before and after sha, pusher when the webhook gives one |
| `github_actions` | a GitHub `workflow_run` webhook (`action: completed`) to the routine's URL, verified with `X-Hub-Signature-256` and the routine's signing secret | `workflows?` (names), `branches?`, `conclusions?` (default `failure`, `cancelled`, `timed_out`) | repository, workflow, branch, sha, conclusion, run URL |

- **GitHub webhooks.**
  - They are verified with `X-Hub-Signature-256`.
  - `ping` is answered 200 and starts nothing.
  - Other `X-GitHub-Event` values are answered 202 and ignored.
  - Bodies up to 256 KB are accepted for GitHub sources, which are larger than 8 KB, and reduced to the compact payload above
    before anything is stored.
  - No GitHub token, app or OAuth is used: the person pastes the URL and the secret into the repository's webhook settings, and the
    routine card shows both with Copy.
- **Push polling.**
  - The Controller keeps the last seen sha per remote and ref.
  - A change it sees is reported as `ref_changed { remote, ref, before, after }` (a new `TeamHostCall`).
  - On the first poll, and after the Host was offline, the current state becomes the baseline, and one catch-up event is sent if a
    watched branch moved.
  - A remote that fails is retried with backoff up to 15 minutes, and the routine card shows the last error.
  - Polling runs only while a `git_push` routine names that Host and folder.
- **Who creates.** Every event source is the person's. A bot may not create one, as today, because a URL or a poll hands outside
  activity the power to start the bot.

### Runs: self-contained and quiet
- An event run is already a fresh sub-session (`routines.ts` `queue`, l.374). Its prompt is the routine's prompt plus the compact
  payload, fenced as data, and nothing else. It does not read the bot's conversation.
- **Quiet by default.**
  - The run ends silently unless it calls `wake_main(reason, text?)`, the triage tool of W9 extended with an optional result text of
    at most 1,000 characters.
  - The bot gets one urgent framed message: `[Routine "CI watch" · event 3 · woke]`.
  - A run that finds nothing to do is recorded `done · quiet`, costs only its own tokens, and starts no turn of the bot.
- Filters that do not match record nothing at all. A matching event inside the 5-minute gap is batched (today's rule, at most 20).
- **Schedules stay at least 5 minutes apart.**
  - This is already true: `every` ≥ 5, and event runs ≥ 5 minutes apart.
  - Push polling at once a minute only detects. It never starts runs faster than the 5-minute gap.

### Protocol
- `RoutineSchedule` `event` gains `source`, `signed?`, `hostId?`, `folder?`, `branches?`, `workflows?` and `conclusions?`.
- `Routine.hook` gains `signingHash?` (the signing secret, stored hashed). The HMAC needs the secret itself, so it is stored
  encrypted with the Relay's state key. See question Q3.
- New `TeamHostCall` `ref_changed`.
- A Relay-to-Controller command `watch_refs { remotes: [{ folder, remote, refs }] }`.
- The Controller advertises `refWatch`.

### Tests
- **Unit (relay-core):** signature checks (good, bad, old timestamp, GitHub HMAC), `ping`, ignored events, the 256 KB limit and the
  compact payload, the branch, workflow and conclusion filters, batching and the 5-minute gap, quiet runs, and `wake_main` with
  text.
- **Unit (controller):** the poller with a stubbed `git`: once a minute per remote, deduplication, baseline and catch-up, backoff,
  and it stops when no routine names it.
- **Contract:** GitHub `push` and `workflow_run` sample payloads as fixtures, which both the filter and the compaction read.
- **E2E flow E40:** a signed webhook and a GitHub-shaped `workflow_run` start one run each. The quiet run leaves the bot idle; the
  waking one reaches it.
- **Local:** one real `git_push` routine on a scratch bare repository.

## 7. How the six fit together

```
   person ─┐   urgent message ─┐   sub-session result (incl. adopted turns, §5) ─┐
           ▼                   ▼                                                 ▼
                    ┌─ the wake: starts a turn of the bot (§4 order) ─┐
 schedule / event ──► check without a model (§2 signals, §6 filters) ──► quiet sub-session (triage / event run)
                                                                          └─ wake_main ─► urgent message ─┘
 normal message / ack ─► held until the next turn
 stop_all (§1) ─► withdraws queued input, cancels turns, stops background work, fails routine runs; audit with confirmed counts
 memory (§3): profile in every turn; log/note found with recall, by the front bot and by its runs
```

- **One wake path.** Everything that starts a turn goes through the urgent rank, and everything else is held. Quiet routines (§2,
  §6) differ from noisy ones only in whether they reach `wake_main`.
- **One stop path.** It covers the main turn, sub-sessions, background tasks (§5 keeps the ids §1 needs), and routine runs (§6).
- **§5 feeds §1 and §2.** The background count that keeps a sub-session `working (background)` is also what Stop stops, and what
  makes W3 stay quiet.
- **§3 keeps the front bot cheap.** The profile is small, and the rest is recalled on demand.

## 8. Order of building (each step committed by path, tests written first)

1. **Memory tiers and `recall`.** Protocol, relay-core, controller tools, Settings fold. This step is independent.
2. **Quiet routines.** Settle rules and the per-message mark.
3. **Urgent messages.** Priority, hold, order, limit. Real-transport integration and E37.
4. **Results always arrive.** Native check first, then adapter adoption, then the Controller's `background` field, backstop and
   bound. Then the conformance case and E39.
5. **Stop everything.** `stopBackground` port, Relay `stop_all`, Controller `stop` and `stop_report`, menu and sheet, then E38.
6. **Event sources.** Signed webhook, GitHub sources, push poller, quiet runs with `wake_main` text, then E40.

**Each step updates its component docs.**
- New: `bot-memory.md`, `bot-messages.md` (priority and hold), `bot-stop.md`, `routine-events.md`.
- Updated: `bot-work-routine.md` (W4 rewritten, W21 on), `bot-presence.md` (P16 background), `provider-behaviour.md` (adopted turns).

**Each step also keeps fixtures and schemas in sync.**
- The protocol version goes to 1.9.0, and new fixtures are added.
- The compatibility digest is not touched on this branch (AGENTS.md).

**Testing.**
- Unit tests and `pnpm arch:check` run here.
- After steps 3, 4 and 6, the owner runs these on the test machine: `pnpm test:changed`, `pnpm test:components`,
  `pnpm test:e2e:flows`, plus `test:native:claude` for step 4.
- WebKit runs once at the end, on the Mac.

## 9. Out of scope
- GitHub App or OAuth, GitHub API polling, and any stored third-party token. Only webhooks and the Host's own `git` are used.
- Event sources beyond push, Actions runs and generic webhooks (issues, PRs, Linear, Sentry). They work through the generic webhook.
- Cron schedules, and schedules under 5 minutes.
- Urgent interrupting a running turn. The person's own input keeps its native behaviour. `send_to_sub_session` with
  `delivery: interrupt` stays as it is.
- Embedding or semantic search for `recall`.
- Migration of old memory beyond loading it as profile and moving the overflow to the log.
- Stop of the person's own non-bot sessions. The stop also does not pause routines or the bot; pausing is separate and existing.
- Adopted native turns for Codex, Copilot, OpenCode and pi. The conformance case records each, and fixes follow only where a check
  shows the same loss.

## 10. Owner's answers (2026-12-08)
Q1 yes (30-minute bound); Q2 cap kept, overflow to the log; Q3 encrypted signing secret (see 11); Q4 itself and its staff line.

## 11. As built (`feat/coordination-gaps`)
Wins over sections 1 to 9. Clauses: `bot-memory`, `bot-messages`, `sub-session-results`, `bot-stop`, `routine-events`, `bot-work-routine` (W4, W21, W22).
- **Memory.** A self-review writes the profile as before, within its caps. The page lists the person's log and notes; a bot's, only `recall`.
- **Urgent.** A message without a priority (an older Controller) is delivered as before; flow E37.
- **Results.** The root cause was confirmed on the real CLI: the Claude adapter skipped the result of a turn Claude Code starts itself,
  after a background command and after every finished subagent. The backstop reads the agent's background count every 15 s. There is
  no E2E flow and no conformance case yet: the scripted provider cannot start a turn itself.
- **Stop.** Hosts confirm with `stop_report`; a bot keeps its last 10 stops; flow E38.
- **Events.** The signing secret is not encrypted with a Relay state key, because the core Relay has none. It is sealed under a key
  derived from the address's own secret, which the Relay keeps only hashed. It can be opened only on a call to that address. This
  needs the owner's agreement in place of Q3. Push detection by `git ls-remote` polling was not built; GitHub's push webhook covers
  it. The flow is E40.
