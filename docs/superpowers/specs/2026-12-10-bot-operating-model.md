# Bot operating model: communicate, manage, own quality

Status: draft for the owner's review, 2026-12-10. Board item 39. Nothing is built until the owner approves.
Extends: [bots design](2026-11-23-bots-design.md), [coordination gaps](2026-12-08-coordination-gaps-design.md) (section 4, urgent
messages, is changed here), [bot reflection and style](2026-11-30-bot-reflection-and-style-design.md).
Component clauses this changes: `bot-messages.md`, `peer-status.md`, `provider-behaviour.md`; new: `bot-handover.md`, `mission-check.md`.

## Why

The problem is not a missing feature. A group of bots does not yet work as a team. Over 2026-12-08 to 12-10 every failure had the
same shape: a main session did the work itself, and so it could neither hear nor be steered, or work was handed over as steps by a
sender who could not see the receiver's situation. The model below is one rule set for every bot. The coordinator follows it as
well; it has no special role.

A **bot** has a **main session**, the one the person and other bots talk to. It also has **workers**: its sub-sessions and the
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
- **Size.** The base text grows past 6,000 characters only by these rules. The answer-first rule stays. The rules for the primary
  bot (`PRIMARY`) lose their coordination wording, because coordination now belongs to every bot.

### 2.2 Bot creation and mission guidance
- **What a mission says.** It says what the bot is for and what it owns:
  - its role;
  - what counts as good work in that role;
  - the environments it holds;
  - the lasting constraints.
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
  - The 30-minute hold of a not-urgent message, the limit of 10 urgent messages per hour from one sender, and the input order stay
    as they are.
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
- **Busy too long.**
  - `peer-status` gains the state **"busy in main session"**: the main session has been in one step for over 2 minutes, or in one
    turn for over 10 minutes.
  - It shows how long, and that messages will be seen at its next step.
  - It is computed from the activity and the step start the Host already reports.
  - It replaces "working" when it applies.
- **Shown to whom.**
  - **The bot itself.** After 10 minutes in one turn, a steered system note reminds it of P1: "move this to a worker".
  - **The person.** The bot's card shows "主会话忙 23 分钟".
  - **Its chief.** The chief sees the state in `list_bots`.
- **Background work.**
  - `list_bots`, `read_bot` and the card show what is running under the bot: live sub-sessions (working or idle), background
    commands and subagents, and routine runs.
  - The counts come from the `delegated` counts and the background task ids of the stop design.
  - "available" is shown only when the main session is idle. When workers are busy it reads "available · 3 workers running", so
    a requester knows the bot can answer even while work runs.

### 2.6 Requester and receiver: agreeing on a goal and checking the result
- **The handover** is a board item, or a message that names one:
  - the brief carries **Goal**, **Done when** (the acceptance criteria), **Evidence** (what to show, on which commit and platform)
    and **Constraints**;
  - the brief is the requester's;
  - `update_board` warns when a brief assigned to another bot or sub-session lacks Goal or Done when. The warning does not block.
- **Agreeing.**
  - The receiver's first act is a message with `reply_to` set to the handover. It restates the goal, gives its plan in one or two
    lines, and names its own questions.
  - The item moves to `working` only then. Until then it reads "waiting for the receiver's plan".
  - The requester corrects the plan by steering. It does not resend the brief.
- **Pinning.**
  - A handover about code names its commit or branch head.
  - A newer handover on the same item supersedes the older one, and the receiver's frame says so ("supersedes m…"). This is how
    crossed messages end.
- **Checking.**
  - The receiver reports `done` with the evidence linked on the item: the run, the commit and the platform.
  - The requester checks the evidence against Done when, not the receiver's wording, and says "fixed" only after that check.
  - A result without evidence is answered with a request for the evidence, not with a rerun by the requester.
- **Progress.** Progress goes to `current_step` and the item, never into messages. A message is sent only for the plan, a
  question, a change of course or the result.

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
- **It rewrites its own mission.** The coordinator asked for this on 2026-12-10.
  - The new mission says what the tester owns: correct, reproducible verification on Linux and Chromium; the health of the
    Linux gate; the reasons for its failures.
  - The steps go into its own skills.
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
- **Interrupting a running turn** by a bot's message. Steer joins the turn and never cancels it. Interrupting stays with the person
  and with a bot's own `send_to_sub_session` `interrupt`.
- **Steering a sub-session's main input from another bot.** Bots still reach a sub-session only through its owner.
- **A model-based check of reflection (P7) or of handover quality** in the product. Both are checked through instructions, review
  and the evaluations in section 5.
- **Making Linux WebKit equivalent to Safari.** It may stay as an extra Linux tier, but it is never evidence for Safari.
- **Migration of old messages or receipts.** Old inbox entries load without receipts. Old `normal` messages keep their meaning as
  not urgent.

## 5. How each part is tested
Each test shows observable behaviour. Each new component clause is listed with the test that closes it.

| Part | Layer | What it proves |
|---|---|---|
| Base instructions (2.1) | Unit, protocol `bots.test.ts` | The four rules open the base text in order; the steer, platform, fault and precedence lines are present; "You coordinate." and "between turns" are gone; the version is 25; the size stays under the limit |
| Mission guidance (2.2) | Unit, controller `bot-tools.test.ts`; component test of the create sheet | The tool descriptions carry the guidance; the placeholder text is in English and Chinese, at 360 px and on desktop |
| Mission check (2.3) | Unit, relay-core `mission-check.test.ts` over a fixture set | M1 to M4 fire on the tester's mission of 2026-12-09 and on crafted cases; they stay silent on its rewrite, on the owner's current missions and on negated texts ("never skip tests"); the result carries the findings and the mission is saved |
| Priority (2.4) | Unit, relay-core `message-priority.test.ts`, protocol | No priority means urgent; `not_urgent` maps to `normal` on the wire and is held for up to 30 minutes; acks have none; the limit of 10 per hour is kept |
| Steer, Host side (2.4) | Integration, controller `task-worker.test.ts` with a scripted session | An urgent message to a busy main session goes `immediate`; a not-urgent one waits; results, rooms and routines wait for the next turn; `send_to_sub_session` uses steer by default and `queue` on request |
| Steer per provider (2.4) | Contract, the provider conformance kit (`pnpm test:providers`) | A provider declaring `whileBusy: steer` accepts input during a turn and emits it in that turn; `queue` and `refuse` yield the next turn |
| The ending-turn race (2.4) | Native assumption checks: `test:native:claude`, `test:native:codex`, `test:native:opencode` | Input steered while a turn ends is folded in or starts the next turn, never lost; Claude folds it at the next tool boundary and not during a running foreground tool |
| Receipts (2.4) | Unit, relay-core `message-receipts.test.ts`; contract, the previous-state load on both stores | delivered, seen, steered and answered are set from the Host's settle; rejection clears them; the last 3 per sender are shown; old entries load without them |
| Busy too long (2.5) | Unit, relay-core `peer-status.test.ts` with an injected clock | One step over 2 minutes or one turn over 10 minutes gives "busy in main session"; idle with workers gives "available · N workers running"; the reminder fires once per turn |
| Background work (2.5) | Component, the bot card on builder states | The counts and "主会话忙 N 分钟" in English and Chinese, at 360 px and on desktop |
| Handover (2.6) | Unit, relay-core `bot-handover.test.ts` | The warning for a brief without Goal or Done when; the item waits for the receiver's plan; a newer handover supersedes the older one and the frame says so |
| End to end | E2E flow E39 "steer and receipts" (Chromium, and WebKit on the Mac) | Two scripted bots: A hands B an item while B runs a long scripted turn; B sees it in that turn and answers with its plan; A's `read_bot` shows "seen (running turn)" and B's card shows "busy in main session" |
| Operating model in practice (P1, P2, P7) | Local/native evaluation by hand, recorded on the item | A real coordinator and the tester take one goal through the model. Pass: the tester's main session never runs a tier, its plan message arrives before work starts, the result links the evidence, and no relay round trip happens |

Section 3 is checked by the coordinator's report to the owner, not by a test: azurelinux1's session list, and one goal carried
through end to end under the new missions.

## 6. The earlier patch (sub-session 1cb1dc35)
- **Kept as the starting point:**
  - the `steers` rule;
  - receipts stored on the inbox entry (`message-receipts.ts`);
  - receipts in `list_bots` and `read_bot`;
  - the `not_urgent` tool value;
  - the communicate-first base rule.
- **Changed:**
  - "You coordinate." is replaced by four rules for every bot, not one;
  - `defaultPriority` is removed rather than kept beside the new default;
  - receipts gain `answered`.
- **Missing, and added by this design:**
  - steer for `send_to_sub_session`;
  - the per-provider fallback and its receipt;
  - the ending-turn check;
  - the busy-too-long status;
  - the mission check;
  - the handover shape;
  - reflection.

## 7. Questions for the owner
1. **Thresholds.** The design uses 2 minutes for one step and 10 minutes for one turn before "busy in main session". Are these
   right?
2. **Steering sub-sessions.** `send_to_sub_session` would steer by default (2.4). Do you want that, or should it stay queue by
   default?
3. **The receiver's plan.** Should the plan message (2.6) be required, so an item cannot move to `working` without it, or only
   asked for in the instructions?
