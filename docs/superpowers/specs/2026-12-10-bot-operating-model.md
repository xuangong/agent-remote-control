# Bot operating model: communicate, manage, own quality

Status: draft for the owner's review, 2026-12-10. Board item 39. Nothing is built until the owner approves.
Extends: [bots design](2026-11-23-bots-design.md), [coordination gaps](2026-12-08-coordination-gaps-design.md) (section 4, urgent
messages, is changed here), [bot reflection and style](2026-11-30-bot-reflection-and-style-design.md).
Component clauses this changes: `bot-messages.md`, `peer-status.md`, `provider-behaviour.md`; new: `bot-handover.md`, `mission-check.md`, `bot-mission.md` (built: 2.7 and the core of 2.3).

## Why

The problem is not a missing feature: a group of bots does not yet work as a team. Over 2026-12-08 to 12-10 every failure had one
shape: a main session did the work itself, so it could neither hear nor be steered, or work was handed over as steps by a sender
who could not see the receiver's situation. The model is one rule set for every bot, the coordinator included. A **bot** has a **main session**, the one the person and other bots talk to. It also has **workers**: its sub-sessions and the
native subagents and background commands of those. A **requester** hands a piece of work to a **receiver**, which is a bot or a
sub-session.

## 1. Principles and their evidence

### P1. The main session communicates, manages and owns quality; workers do the work
- **Communicates.** The main session answers any input within its next step. It never holds a step longer than about a minute: a
  test tier, a build, an investigation or a long command goes to a worker.
- **Manages.** It turns a goal into its own plan, places each part on a worker, follows the workers, and corrects them as it goes.
- **Owns quality.** It checks each worker's result against the acceptance criteria before it reports the result as done. It also
  improves how its kind of work is done, in its own skills, mission and Host notes, without waiting to be told.
- **Evidence.**
  - The azurelinux1 tester ran every tier in its own main session. There was one session on the Host, at a load of 7 to 12.
    Messages to it waited behind runs of 20 minutes.
  - The coordinator read the tester as "available" while it ran work in the background.
  - The coordinator claimed "fixed" before there was evidence, so it owned the report but not the result.

### P2. Work is handed over as a goal, never as steps
- **What a handover carries:**
  - the goal;
  - the acceptance criteria: what must be true;
  - the evidence expected: which runs, on which commit and platform, and what the output must show;
  - the constraints: the environment, what must not be done, and the deadline.
- **What it leaves out:** the steps and the commands. The receiver owns those.
- **The receiver confirms first.** Before it starts, it restates the goal and its plan in one short message. A mismatch costs one
  message, not a run.
- **Evidence.**
  - The tester's mission was written by the coordinator as a procedure: "poll long work in your own turn". It was followed
    literally, and it overrode the base rule "hand work of any size away".
  - The owner's ruling: an instruction that is too specific limits the receiver. The receiver should find out for itself how to
    do the work well.

### P3. Work is placed by its dependencies
- **Two questions place each piece of work:**
  - What environment does it need? For example, Safari runs only on the Mac, and a Linux build runs on azurelinux1.
  - What must logically come before it?
- **Load is not a reason to place work.** Neither is a preference for a person or a bot.
- **A loop goes where its slowest dependency is.** When fixing and verifying depend on one environment, the whole loop goes to the
  one owner who has that environment. It is not split across bots and relayed.
- **Evidence.**
  - One scroll bug took six relay rounds of 20 to 40 minutes. A dev sub-session on the Mac pushed, the coordinator relayed, the
    tester ran the check, and the coordinator relayed the answer back.
  - 0.3.43 was tied to an unrelated migration. The release scope followed what happened to be ready, not what depended on what.

### P4. Messages reach the receiver's running turn by default
- A message from a bot joins the receiver's running turn before that turn's next step. This is **steer**. An idle receiver starts a
  turn.
- Only a message that is independent of the receiver's current work and can wait is marked **not urgent**. It waits for the
  receiver's next turn, for at most 30 minutes.
- Every message carries **read receipts** that its sender can read:
  - **delivered**: the receiver's Host has it;
  - **seen**: the session took it in, either inside a running turn or by starting a new one;
  - **answered**.
- **Evidence.**
  - Normal-priority messages were held for 30 minutes before requests defaulted to urgent.
  - Even an urgent message waited for the end of a running turn. A correction sent mid-run arrived after the run it was meant to
    correct.
  - The tester acted on superseded commits several times. A newer message existed, but the turn could not see it.
  - The coordinator could not tell "sent" from "read", so it sent again. The repeats crossed in flight.

### P5. Verification happens on the real target platform
- The evidence comes from the platform the acceptance criteria name:
  - Safari means Apple WebKit on the Mac;
  - Chromium runs on Linux or on the Mac.
- A simulated platform changes the premise of the test. Its result is not evidence for the real platform.
- A test is never changed, loosened or skipped so that it passes somewhere else.
- **Evidence.** Docker Linux WebKit was used in place of Safari. It produced 21 failures that exist only on Linux. Tests were
  weakened to pass them, and that work was then reverted. The owner's ruling: Safari runs only on the Mac.

### P6. Infrastructure faults are fixed, not routed around
- When a Host, a gate or a tool misbehaves, the fault becomes an item with an owner and a root cause.
- Work is not moved away from the fault to make it disappear.
- **Evidence.** Work was moved off the Mac to avoid its memory storms. The owner's ruling: fix the storms, do not avoid them.

### P7. A front bot reflects in the continuous context before it acts
- Before a bot acts on what the person writes, it places the new message in the conversation so far:
  - What earlier rulings constrain this message?
  - What larger goal is the person steering toward?
  - What did I just get wrong?
- It says that understanding in one line, then acts.
- A brief to a worker carries this context: the relevant part of the conversation, not a list of features.
- **Evidence.**
  - Item 39 was first handed to a sub-session as a feature list: steer, receipts, a mission check. The owner interrupted it.
    Their words: understand this whole sequence first, and put how to do it in the larger context.
  - The owner called this the core quality a front bot must have.
- **Supporting evidence.** Progress-note noise and announcing conclusions before the evidence came from acting on the latest
  message alone, not on the thread as a whole.

### P8. A chief owns its staff's missions, and missions are live
- A bot's chief (its recruiter, or a bot above that in the chief line) owns the bot's mission and way of working, not only its
  tasks, goals and acceptance criteria.
- When the way of working changes, or a mission goes stale (old names, procedures, a first task long finished), the chief
  rewrites it at once in three parts: **purpose**, **how it works**, **limits**. The new mission takes effect in the running turn.
- The bot also keeps its own mission current from experience, and its chief sees every such change.
- **Evidence.**
  - The azurelinux1 tester's mission still named 栗子 and listed procedures until the owner pointed it out.
  - No tool let the coordinator change it. It could only send the tester a markdown file and ask it to apply it; the owner called
    that a sham.
  - The tester then sat 2 hours in one turn with 15 unread messages, still on the old mission, until the coordinator used
    `stop_all`.

## 2. Where each principle lands

### 2.1 Base instructions (every bot, `BOT_INSTRUCTIONS_VERSION` 25)
- **Order.** The base text opens with four rules, in this order. They replace "You coordinate." (P1) and the line "Bots' messages
  reach you here between turns".
  1. **Communicate first (P1).**
     - "Your main session must always be free to answer. Keep each step short. Anything that takes over a minute goes to a worker:
       a sub-session (create_sub_session), or a command or subagent run in the background."
     - "You do not run test tiers, builds or investigations in your main session."
  2. **Manage and own the result (P1, P2).**
     - "Turn a goal into your own plan. Place each part by what it needs: an environment, or what must come first."
     - "Check each result against the acceptance criteria before you call it done. Report the evidence, not your belief."
     - "When you find a better way to do your kind of work, record it (save_skill, update_mission, the Host's note)."
  3. **Hand over goals (P2).**
     - "When you hand work over, give the goal, the acceptance criteria, the evidence you expect and the constraints, never the
       steps."
     - "When you receive work, restate the goal and your plan in one message before you start. If something is unclear, ask."
  4. **Reflect before you act (P7).**
     - "Before acting on what the person writes, place it in the conversation so far: earlier rulings, the larger goal, your own
       last mistakes. Say your understanding in one line, then act."
     - "A brief to a worker carries that context."
- **Steer (P4).**
  - "Bots' messages reach you inside a running turn, before your next step. If one changes your work, change course now. One
    marked not urgent waits for your next turn."
  - "Mark a message not urgent only when it is independent of the receiver's current work and can wait."
  - "list_bots and read_bot show whether your messages were delivered, seen and answered. Do not resend one that was seen."
- **Platform and faults (P5, P6).**
  - "Verify on the platform the criteria name. Never change, loosen or skip a test so it passes elsewhere."
  - "When infrastructure fails, fix it or hand the fault to its owner as an item. Do not move work away from it."
- **Precedence.** "Your mission says what you are for. These rules say how every bot works. Where your mission seems to contradict
  them, these rules win: tell your chief or the person."
- **Size.** The base text is injected every turn, so it stays under the 6,300 characters of version 24 (now about 6,150): the new
  rules are paid for by tightening the rest, not by raising the limit. The answer-first rule stays.

### 2.2 Bot creation and mission guidance
- **What a mission says**, in three headed parts (P8): **Purpose** (its role and what counts as good work in it), **How it
  works** (the model's rules as they apply to it, the environments it holds, whom it serves), **Limits** (lasting constraints).
- **What a mission does not say.** It never gives procedures, commands or polling plans. Those belong in skills, which the bot
  writes for itself.
- **Tool descriptions.** `create_bot` and `update_mission` say this in one sentence each. `create_bot`'s first message carries the
  first goal in the handover shape of 2.6.
- **The person's create sheet** shows the same guidance as the placeholder text of the mission field, in English and Chinese.

### 2.3 Mission check
- **When it runs.** The Relay runs a check without a model on every mission text: on `create_bot`, on `update_mission`, and on the
  person's edit in Settings.
- **Never blocking.** The mission is always saved. The check returns `mission_check: [{ rule, excerpt }]` in the tool result. The
  page shows the same findings under the mission field, in English and Chinese.
- **Rules.** Each rule is a small, named, case-folded pattern set in English and Chinese.
  - **M1 "runs long work itself".** For example: "poll", "wait for … to finish", "in your own turn", "run the tests yourself",
    "轮询", "自己跑".
  - **M2 "a procedure".** For example: three or more numbered or imperative steps, or literal shell commands (`pnpm`, `git`, `npm`,
    a path with flags).
  - **M3 "weakens verification".** For example: "skip", "loosen", "mark flaky", or "accept failures" next to "test" or "gate",
    unless the text negates it ("never skip").
  - **M4 "a different platform for a named one".** For example: "Docker WebKit" or "Linux WebKit" next to "Safari".
  - **M5 "stale".** A bot name that is not in the account's roster today, or a board item key that is done or cancelled.
  - **M6 "missing part".** No Purpose, How it works or Limits heading (2.2).
- **Rechecks.** M5 also runs when a bot is renamed or removed and when an item a mission names is finished. Findings on a staff
  bot's mission go to its chief as one not-urgent note, once per finding.
- **What a finding asks.** A finding names its rule and asks the writer to move the content to a skill, or to restate it as a
  goal. The bot sees the finding in its next input as well, so a mission written for it by its chief reaches it with the warning.
- **Calibration.** The patterns are tuned against a fixture set: the tester's mission of 2026-12-09 (M1 and M2 must fire) and its
  rewrite, together with every mission in the owner's account today (none of which may fire, apart from the ones the owner
  agrees are procedural).

### 2.4 Message delivery: steer by default
- **Priority.**
  - The `message` priority values become `urgent` (the default) and `not_urgent`. The wire keeps `normal` for `not_urgent`.
  - `defaultPriority`'s rules by chief, item and request are removed. Every message that is not an ack is urgent unless its sender
    says otherwise.
  - The 30-minute hold and the input order stay. The limit of 10 urgent per hour catches runaway loops only: a chief's messages to its
    staff and replies (`reply_to`) are exempt, and the rest count per item. Evidence: 2026-12-10, a chief's request to the tester
    (`m6957249c562e`) was demoted to normal.
- **Steer.**
  - An urgent message to a bot's main session is delivered with `immediate` delivery while a turn runs.
  - A sub-session's own work input (`send_to_sub_session`) gains the delivery `steer` and makes it the default. `queue` and
    `interrupt` stay, so a correction reaches a worker mid-run.
  - Tasks' results, rooms, links and routine runs still go between turns. They start work, they do not correct it, and steering
    them would race a turn that is ending.
- **Per provider**, from `provider-behaviour` `input.whileBusy`:

  | Provider | whileBusy | What a steered message does | Receipt `seen_in` |
  |---|---|---|---|
  | Claude | steer | joins the native queue and is folded in at the next tool boundary (`queued_command`); a long foreground tool call delays it until that call ends | running turn |
  | Codex | steer | `turn/steer` into the active turn | running turn |
  | OpenCode, pi | steer | the native prompt queue of the running session | running turn |
  | Copilot | queue | waits for the next turn | new turn, with `steer: unsupported` |
  | DSH | refuse | waits for the next turn | new turn, with `steer: unsupported` |

  A provider that does not steer is still correct, because the message goes next turn. The receipt tells the sender why it was
  not seen mid-turn.
- **The ending-turn race.**
  - A steer that the native runtime accepts while its turn ends must not be lost. It is either folded into the turn or starts the
    next one.
  - Each steering provider proves this in a native assumption check.
  - A provider that fails the check is marked `whileBusy: queue` until it passes.
- **Read receipts.**
  - They are kept on the receiver's inbox entry of the message, as the earlier patch did: `delivered`, `seen`, and `steered` when
    seen inside a running turn.
  - They also gain `answered`, set by the settle rules of the coordination gaps design, section 2.
  - `list_bots` and `read_bot` show the sender its last 3 messages to that bot, with the receipts.
  - The person sees them as a quiet line under a bot's message in a room or chat: "已送达 · 已读（进行中）".
  - A message that was rejected or cancelled clears its receipts.

### 2.5 Status: a main session busy too long, and background work
- **Busy too long.** `peer-status` gains **"busy in main session"**, replacing "working" when the main session has been in one
  step for over 2 minutes or one turn for over 10. It shows how long, and that messages are seen at its next step. It is computed
  from the activity and step start the Host already reports.
- **Shown to whom.** The bot itself: after 10 minutes in one turn, a steered system note reminds it of P1 ("move this to a
  worker"). The person: the card shows "主会话忙 23 分钟". Its chief: the state in `list_bots`.
- **Background work.** `list_bots`, `read_bot` and the card show what runs under the bot: live sub-sessions, background commands
  and subagents, routine runs (from the stop design's `delegated` counts and task ids). "available" means the main session is
  idle; with busy workers it reads "available · 3 workers running", so a requester knows the bot can still answer.

### 2.6 Requester and receiver: agreeing on a goal and checking the result
- **The handover** is a board item, or a message naming one. The requester's brief carries **Goal**, **Done when** (acceptance
  criteria), **Evidence** (what to show, on which commit and platform) and **Constraints**. `update_board` warns, without
  blocking, when a brief assigned to another bot or sub-session lacks Goal or Done when.
- **Agreeing.** The receiver's first act is a `reply_to` message restating the goal, its plan in one or two lines and its
  questions. Only then does the item move to `working` (until then: "waiting for the receiver's plan"). The requester corrects
  the plan by steering, not by resending the brief.
- **Pinning.** A handover about code names its commit or branch head. A newer handover on the same item supersedes the older one,
  and the receiver's frame says so ("supersedes m…"). This is how crossed messages end.
- **Checking.** The receiver reports `done` with the evidence linked on the item (run, commit, platform). The requester checks it
  against Done when, not the receiver's wording, and says "fixed" only then. A result without evidence gets a request for it, not
  a rerun by the requester.
- **Progress** goes to `current_step` and the item, never into messages. A message carries only the plan, a question, a change of
  course or the result.

### 2.7 Live missions: a chief sets its staff's missions, a bot keeps its own (P8; built first)
- **Tool.** `update_mission({ mission, bot?, why, interrupt? })`. Without `bot` it is the caller's own mission. With `bot`, the
  target must be in the caller's chief line (its recruiter or a bot above that); anything else answers `forbidden`. The whole
  mission is written, never a patch. `why` is one line.
- **Both paths are one record.** The Relay saves the mission with who, when and why, keeps the last 5 versions, and runs the
  mission check (2.3) on every write, the chief's and the bot's own. Findings return to the writer; on a staff write they also
  reach the bot, on a self-write its chief.
- **The chief sees self-updates.** A bot's own `update_mission` sends its chief one not-urgent note ("<bot> updated its mission:
  why · view") and appears in the chief's `read_bot` with the diff.
- **Reaching the bot.** The existing standing-update input carries the new mission, framed "[Mission updated by <chief>: why]".
  - **Idle:** it starts a turn.
  - **Busy:** it is steered into the running turn like an urgent message (2.4), so the bot changes course at its next step. A
    provider that does not steer gets it at the start of the next turn.
  - **Stuck in one step:** when the bot is "busy in main session" (2.5) the tool result says so; `interrupt: true` cancels the
    running turn so the new mission starts a fresh one (the chief line may already do this with `stop_all`).
  - **Paused or offline:** it waits; the bot reads it first when it resumes. Later updates replace an unread one.
  - New sessions of the bot (sub-sessions, a move) open with the new mission in their standing instructions.
  - The update's receipt (delivered, seen) shows in the chief's `read_bot`, as for a message.
- **The person sees it.**
  - A quiet line in the staff bot's conversation and in the chief's: "Mission updated by OrchardBot 迭代: why · view" /
    "使命已由 OrchardBot 迭代 更新：why · 查看".
  - The bot details panel shows the mission with "edited by … · time", the versions with a diff of each, and a restore action
    for the person. The person's own edit in Settings is recorded as a version too.
- **Instruction.** Base rule 2 (2.1) gains: "You own your staff's missions. When their way of working changes or a mission goes
  stale, rewrite it at once with update_mission (bot), in three parts: purpose, how it works, limits."

## 3. What changes at once, before any code

These changes are made through missions, notes and the way work is handed over. They need no release.

### Coordinator (OrchardBot 迭代)
- **Its own main session runs no tier.**
  - Safari and WebKit tiers are Mac work, and the coordinator runs them in its own sub-sessions on the Mac (P3, P5).
  - Until the tester works by this model, the coordinator runs the tests itself in sub-sessions. The owner accepted this.
- **It hands the tester goals in the 2.6 shape.** For example: "Done when: `pnpm verify` and the Chromium component and flow tiers
  pass on commit X on Linux; evidence: the run summaries linked on the item".
  - It sends no commands or tier lists.
  - It waits for the tester's plan before it counts the item as started.
- **It stops relaying between workers (P3).** When a fix must be verified on one platform, the whole loop of fixing and verifying
  goes to one owner on that platform:
  - Safari fixes: a sub-session on the Mac.
  - Linux-only failures: the tester, which fixes them on its own branch and reports the commit.
- **Every request names a commit.** A new request on the same item says that it supersedes the older one.
- **A release contains one goal.** Nothing unrelated rides along, so no migration is tied to a fix (P3).
- **The Mac's memory storms are an item with an owner and a root cause (P6).**
  - The coordinator diagnoses them with `arc-diagnose-mac-memory-storm`.
  - It does not move tiers away from the Mac to avoid them.
- **It reflects first (P7).** Each answer to the owner opens with one line placing the message in the thread. Briefs to
  sub-sessions carry the relevant part of the conversation.
- **It claims "fixed" only with the evidence linked.**

### Tester (azurelinux1)
- **The coordinator rewrites the tester's mission (P8)** in three parts, without 栗子 or procedures; it sets it itself with 2.7,
  built first. Purpose: correct, reproducible verification on Linux and Chromium, and the Linux gate's health.
- **Each tier or investigation runs in its own sub-session.** The main session only plans, places work, follows it, checks it and
  reports. Messages to it are answered within minutes.
- **It owns quality.** It finds its own ways to make runs faster, steadier and more trustworthy, records them in its skills and
  its Host note, and proposes gate changes as items.
- **It never stands in for another platform.** It never weakens a test so that it passes on Linux.
- **The coordinator checks the shift.** `list_sessions` on azurelinux1 should show sub-sessions running the tiers and an idle or
  short-turned main session. The coordinator reports what it sees to the owner. Until code lands, that check replaces 2.5.

## 4. Out of scope
- **Automatic placement of work** by a model or scheduler. Placement stays the judgement of the bot that owns the goal; `host:
  auto` is unchanged.
- **Blocking a mission or a brief.** The checks warn and never refuse.
- **Interrupting a running turn** by a bot's message: steer never cancels. Interrupting stays with the person, `stop_all`, a
  chief's `update_mission` `interrupt`, and a bot's own `send_to_sub_session` `interrupt`.
- **Another bot steering a sub-session.** Bots reach a sub-session only through its owner.
- **A model-based check of reflection (P7) or handover quality.** Instructions, review and section 5's evaluations cover them.
- **Linux WebKit as Safari.** It may stay an extra Linux tier, never evidence for Safari.
- **Migration.** Old inbox entries load without receipts; old `normal` messages mean not urgent; an old mission is version 1.

## 5. How each part is tested
Each test shows observable behaviour. Each new component clause is listed with the test that closes it.

| Part | Layer | What it proves |
|---|---|---|
| Base instructions (2.1) | Unit, protocol `bots.test.ts` | The four rules open the base text in order; the steer, platform, fault and precedence lines are present; "You coordinate." and "between turns" are gone; the version is 25; the size stays under the limit |
| Mission guidance (2.2) | Unit, controller `bot-tools.test.ts`; component test of the create sheet | The tool descriptions carry the guidance; the placeholder text is in English and Chinese, at 360 px and on desktop |
| Mission check (2.3) | Unit, relay-core `mission-check.test.ts` over a fixture set | M1 to M6 fire on the tester's mission of 2026-12-09 (栗子, procedures) and on crafted cases; M5 rechecks on a rename and a finished item; they stay silent on its rewrite, on the owner's current missions and on negated texts ("never skip tests"); the result carries the findings and the mission is saved |
| Priority (2.4) | Unit, relay-core `message-priority.test.ts`, protocol | No priority means urgent; `not_urgent` maps to `normal` on the wire and is held for up to 30 minutes; acks have none; the limit of 10 per hour is kept |
| Steer, Host side (2.4) | Integration, controller `task-worker.test.ts` with a scripted session | An urgent message to a busy main session goes `immediate`; a not-urgent one waits; results, rooms and routines wait for the next turn; `send_to_sub_session` uses steer by default and `queue` on request |
| Steer per provider (2.4) | Contract, the provider conformance kit (`pnpm test:providers`) | A provider declaring `whileBusy: steer` accepts input during a turn and emits it in that turn; `queue` and `refuse` yield the next turn |
| The ending-turn race (2.4) | Native assumption checks: `test:native:claude`, `test:native:codex`, `test:native:opencode` | Input steered while a turn ends is folded in or starts the next turn, never lost; Claude folds it at the next tool boundary and not during a running foreground tool |
| Receipts (2.4) | Unit, relay-core `message-receipts.test.ts`; contract, the previous-state load on both stores | delivered, seen, steered and answered are set from the Host's settle; rejection clears them; the last 3 per sender are shown; old entries load without them |
| Busy too long (2.5) | Unit, relay-core `peer-status.test.ts` with an injected clock | One step over 2 minutes or one turn over 10 minutes gives "busy in main session"; idle with workers gives "available · N workers running"; the reminder fires once per turn |
| Background work (2.5) | Component, the bot card on builder states | The counts and "主会话忙 N 分钟" in English and Chinese, at 360 px and on desktop |
| Staff missions (2.7) | Unit, relay-core `staff-mission.test.ts`; integration, controller `task-worker.test.ts`; component, the details panel | Chief line allowed, others `forbidden`; 5 versions with who, when, why; the check runs on staff and self writes; a self-write notifies the chief; idle starts a turn, busy is steered, `interrupt` cancels, paused waits and a newer update replaces an unread one; the quiet line and version diff in en and zh |
| Handover (2.6) | Unit, relay-core `bot-handover.test.ts` | The warning for a brief without Goal or Done when; the item waits for the receiver's plan; a newer handover supersedes the older one and the frame says so |
| End to end | E2E flow E39 "steer and receipts" (Chromium, and WebKit on the Mac) | Two scripted bots: A hands B an item while B runs a long scripted turn; B sees it in that turn and answers with its plan; A's `read_bot` shows "seen (running turn)" and B's card shows "busy in main session" |
| Operating model in practice (P1, P2, P7) | Local/native evaluation by hand, recorded on the item | A real coordinator and the tester take one goal through the model. Pass: the tester's main session never runs a tier, its plan message arrives before work starts, the result links the evidence, and no relay round trip happens |

Section 3 is checked by the coordinator's report to the owner: azurelinux1's session list, and one goal carried end to end.

## 6. The earlier patch (sub-session 1cb1dc35)
- **Kept:** the `steers` rule, receipts on the inbox entry, receipts in `list_bots` and `read_bot`, `not_urgent`.
- **Changed:** "You coordinate." becomes four rules for every bot; `defaultPriority` is removed; receipts gain `answered`.
- **Added by this design:** sub-session steer, the per-provider fallback, the ending-turn check, the busy status, the mission
  check, staff missions (2.7), the handover shape, reflection.

## 7. Open questions and build order
- **Decided by the coordinator for the owner, 2026-12-10, built in slice 3:** (1) busy is 2 min per step and 10 min per turn;
  (2) `send_to_sub_session` steers by default; (3) the receiver's plan is required before an item counts as `working`; (4) `why`
  is required on a staff write. Each is easy to change later.
- **Build order:** (1) live missions, 2.7 with its part of 2.3; (2) steer and receipts, 2.4; (3) busy status, 2.5; (4) the base
  instructions, 2.1, and mission guidance, 2.2; (5) handover, 2.6; (6) the rest of 2.3.
