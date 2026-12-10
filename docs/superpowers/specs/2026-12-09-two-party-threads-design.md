# Two-party threads: conversations between bots, sub-sessions and subagents

Status: design, 2026-12-09, board item 32. Not built. Mockups: `assets/2026-12-09-two-party-threads/` (`mockup.html`, and its PNGs).
Inputs: the owner's Grok-app screenshots (2026-12-09), [Orchard IM design](2026-11-20-orchard-im-experience-design.md),
[bots design](2026-11-23-bots-design.md) 3.1–3.5, [conversation column](../../current/agent-remote/components/conversation-column.md) V4/V12/V14,
[timeline turns](../../current/agent-remote/components/timeline-turns.md), [bot presence](../../current/agent-remote/components/bot-presence.md) P16/P17.

**Correction, 2026-12-10, before building: section 4 is wrong for messages a bot sends.** A `tool_call` item holds only `name`,
`detail` and `result`, never the call's arguments. The `message` call's `to` and `text` are therefore not in the sender's timeline. Its result is
`{ outcome, messageId, reason?, priority? }`. The Relay's inbox `recent` keeps ids and receipts (`delivered`, `seen`, `steered`, `answered`),
but no text. The page therefore cannot name the receiver of an outbound marker, or show what was sent, from the bot's own timeline.

Inbound messages, sub-sessions and subagents are unaffected:
- inbound messages are framed with sender and text;
- a sub-session's brief is the first frame of its own timeline, its results are frames in the owner's timeline, and its id and title come from the Teams;
- a subagent's description is in `detail`, its prompt is in its child transcript, and its result is in `result`.

Ways to close the gap, for a decision:
- **(a)** The page reads both bots' timelines. `message` results gain `to: { botId, name }`, a small protocol and Relay change. The thread
  takes our side from the receiver's `[Message from us · m…]` frames. The cost is a second timeline to load and page per thread.
- **(b)** The Relay keeps each message's text (300 characters or less) on the receiver's `recent` entry, which already holds 64 at most,
  so about 20 KB per inbox. It serves `GET /v1/remote/bots/<a>/thread?with=<b>`, which merges both inboxes and returns the receipts 0.3.47 added:
  delivered, seen in the running turn or a new turn, answered. `message` results gain `to`. Older history comes from the timeline's inbound frames.
  This is the only way the thread can show read receipts, because the page sees no receipts today.
- **(c)** Adapters project the arguments of the bot tools into `detail`. This changes the protocol for six adapters. Not recommended.

0.3.47 also changes the wording. A `· urgent` (steered) inbound message gets a chip, "joined the running turn" / "插入正在进行的一轮".

## 0. The problem and the shape of the answer

Today a bot's conversation carries everything its exchanges with others produce:
- incoming `[Message from …]` inputs, already one `<details>` line per sender (`TaskInputItem.tsx`);
- its own `message` tool calls inside the work, with their arguments and outcomes;
- acknowledgements ("received, working on it") followed by the real reply;
- `create_sub_session` / `send_to_sub_session` calls, and `[Sub-session … · result]` cards with the whole summary;
- native subagent calls (Claude `Agent`/`Task`), with their prompts and results.

The person reads the bot's words to them and has to skip the rest.

The target keeps one rule: **the bot's conversation shows what the bot says to the person; each exchange with someone else is one quiet
marker line, and the exchange itself lives in its own read-only two-party thread.** The person's bubbles and the bot's answer
bubbles are unchanged. "我去问一下新闻发言人。" stays a bubble, then the marker "发消息给 ‹avatar› 新闻发言人", then the bubble "已经问了，等他回我，我再转给你。",
and in the next turn the marker "消息来自 ‹avatar› 新闻发言人", then the forwarded answer.

## 1. What collapses into a marker

An **exchange event** is one input or tool call that belongs to the bot's dealings with a **counterpart**, which is
another bot, a room, a sub-session or a subagent. A pure rule (`agent-client` `presentation/exchanges.ts`, `exchangeEvents(entry)`) reads
it from a replica entry: parsed frames (`parseTaskInputs`) and the bot tools by their normalised name (`message`, `create_sub_session`,
`send_to_sub_session`, `communicate_update`, the native subagent tools). It never reads model text for identity.

| Source in the timeline | Counterpart | Direction | Matched by |
|---|---|---|---|
| `[Message from X · m… (· reply to m…)]` input | bot X | in | its `messageId`; `reply_to` links it to our outbound message |
| `message` tool call to a bot (`to`, `text`, `reply_to?`, `status?`), result `{ outcome, messageId }` | bot `to` | out | result `messageId`; `reply_to` links it to the inbound one |
| A reply sent from final text (no tool; bots design 3.3) | bot X | out | arrives as the next `[Message from …]` at X; here it is the turn's final text, so it stays a bubble (see "stays inline") |
| `[Room "R" · r… · your turn · n new]` input | room R | in | room id |
| `message` to a room (also `pass: true`) | room R | out | room id; a pass draws no marker, only a "passed" line in the thread |
| `create_sub_session` / `send_to_sub_session` call | sub-session S | out | the result's `sub_session_id` / the argument |
| `[Sub-session S · result / failed / interrupted / ended · …]` input | sub-session S | in | task id |
| Native subagent call (Claude `Agent`/`Task`, Codex spawn), with its result | subagent A | out, then in | the call's item id; a background subagent's later task notification by its child id |
| In a sub-session's own conversation: later `[Sub-session S · message · from P]` inputs and its `communicate_update` calls | parent bot P | in / out | task id |

A board item tag (`splitItemTag`) on a message stays on it: the marker adds "· #12" after the name, as the details line does today.

**Stays inline, as today:**
- every bubble of the person and every answer bubble of the bot, including the final-text reply of a bot without tools;
- approvals, questions, failures, and notices;
- `[Sub-session … · needs the person]`: it is a card, because the person must act;
- `[The person wrote to …]` and `[The person asks from …]`: they are the person's own words;
- the opening brief of a sub-session's own conversation: the card that explains why the session exists. Only later briefs become markers;
- standing instructions, routines, the work log, and item and chief changes: these stay Activity events (V4). Assistant messages
  leave the Activity event kinds (`foldedEventCount` / `onlyFoldedEvents` drop `assistant`), so an Activity run stops at a marker;
- **failed sends**: outcomes `forbidden`, `unreachable` and `unknown`, and a `create_sub_session` refused or failed.
  These are markers in the warning tone and never grouped (2.2). `held` is a normal marker with the words "waits for X to come online".

The work disclosure no longer lists the tool calls that became markers, and its step count excludes them. Trace and the Replica Inspector still
show every one of them (section 6).

## 2. The marker line

### 2.1 Wording

`X` is the counterpart's avatar and name. One marker per counterpart run (2.2).

| Event | en | zh |
|---|---|---|
| out, bot | Message to X | 发消息给 X |
| in, bot | Message from X | 消息来自 X |
| several, one direction | 3 messages to X / 3 messages from X | 发了 3 条消息给 X / 收到 X 的 3 条消息 |
| both directions | 4 messages with X | 与 X 往来 4 条消息 |
| room, our turn | Your turn in R · 3 new | 在 R 中轮到发言 · 3 条新消息 |
| room, posted | Posted in R | 在 R 中发言 |
| sub-session, brief | Handed to sub-session T | 交给子会话 T |
| sub-session, result | Sub-session T finished / could not finish / was interrupted / ended | 子会话 T 完成了 / 没能完成 / 被中断 / 已结束 |
| subagent, running | Handed to subagent D | 交给子代理 D |
| subagent, ended | Subagent D finished · 2 min | 子代理 D 完成 · 2 分钟 |
| failed send | Could not send to X · unreachable | 没能发给 X · 无法送达 |
| held send | Message to X · waits for X to come online | 发消息给 X · 等对方上线 |

A subagent is **one** marker that changes in place, from running to ended, because its call and its result are one item. The title of a
sub-session and the description of a subagent are cut at 40 characters with an ellipsis. An ack and the reply that follows it are two
messages of the same run. Both directions show in one line ("与 X 往来 2 条消息"), so an ack never shows as a line of its own.

### 2.2 Grouping (`exchangeMarkers`, pure, unit tested)

1. **Placement.** The inbound events of a turn's prompt make markers at the top of the turn, in the place of the prompt bubble. The
   outbound events in its work make markers after the work line and before the answer, in call order. A turn whose prompt is only
   exchange frames has no prompt bubble.
2. **Merge.** Adjacent events with the same counterpart, with no visible row between them, are one marker with a count and the
   wording of 2.1.
3. **Quiet turns join.** A turn whose only visible content is markers merges with its neighbours by rule 2, across turns. Such a turn
   has no answer bubble, no failure and no request, and its work is routine. Example: an inbound message and the bot's ack, then the
   inbound reply. A turn with an answer bubble ends the run.
4. **Stack.** Up to three adjacent markers for different counterparts stack as separate lines. A fourth or later collapses into a
   last line, "and 2 more conversations" / "另有 2 段对话", which opens in place to the rest.
5. **Kept apart.** A failed send, a search hit and a Trace target keep their own marker and never merge, so search and Trace can
   land on it. This is the existing `revealed` set of `activityBlocks`.
6. **Stable keys.** A marker is keyed by its first event's entry key, so a marker that grows keeps its identity across folds (C19).

### 2.3 Unread and live state

- **New.** A marker whose newest inbound event the person has not seen in its thread has a 6 px brand dot after the name and
  `text` weight instead of `text-secondary`. Seen state is per device: the newest message id opened per counterpart, kept in the
  page's local store. No protocol change. Opening the thread clears it.
- **Waiting.** An outbound bot message whose reply has not come yet ends with "· waiting for a reply" / "· 等回复". A sub-session or
  subagent that still works shows its avatar with the working mood (it bobs, and stays still under reduced motion).
- **Presence.** The marker avatar is drawn at rest. The thread header carries the counterpart's presence dot (P1–P5, P16).

### 2.4 Look

- One centred line on the conversation ground, the shape of the existing timestamp and day dividers. The text is footnote 13 px
  in `text-secondary`: the avatar (16 px), the verb words, then the name in `text` weight, and a `›` chevron in `ink-faint`.
  Max width 100 % − 48 px. The name truncates first and the verb never does.
- **Phone (320, 390).** The visible line is 20 px, and the hit area is padded to 44 px (coarse pointer). It wraps to two lines only
  when the verb and a 6-character name cannot fit; the count moves to line 2. There is no hover state, and the pressed state is a `fill` capsule.
- **Desktop.** The hover state is a `fill` capsule behind the line, the cursor is a pointer, and the focus ring is the kit's. The open
  thread's marker keeps the `fill-strong` capsule while the side pane shows it.
- A warning-tone marker uses `warning` text with a small warning glyph in place of the chevron. It still opens the thread, where the
  failed message shows its outcome.
- Accessibility: each marker is a `button` named by its words ("Message from Press Officer, opens the conversation"). A stack is a list.

## 3. The thread view

### 3.1 Opening

- **Phone:** a full-height `Sheet` from the bottom. Its grabber and a swipe down close it, and Back closes it (the navigation stack
  pushes `thread:<counterpart>`). The conversation underneath keeps its scroll.
- **Desktop:** the panel beside the conversation (the `BotWorkspace` slot of the details panel, 360–440 px). It replaces the details
  while open, and its close button returns to them. A narrow window (< 900 px) uses the sheet.
- The address gains `?thread=<kind>:<id>`, so a reload or a shared link reopens it. Esc closes it.

### 3.2 Header

- Both avatars stacked, 32 px, the counterpart's overlapping ours by 10 px with a 2 px `surface` ring.
- The title is "新闻发言人 与 OrchardBot", or the sub-session title, the subagent description, or the room name.
- Beneath, a footnote line with the counterpart's presence dot and words, then "· 12 条消息".
- On the right: a **"只读" / "Read-only" badge** (kit `Badge`, neutral), and an overflow menu with Search, "Show in Trace" and,
  for a sub-session or subagent, "Open its conversation".
- A room shows up to three member avatars and "+N".

### 3.3 Body

- Bubbles oldest to newest; on open it scrolls to the newest.
- Each bubble has the sender's 24 px avatar and name above its first bubble of a run. Ours sits on the right in `fill`, theirs on the
  left in `surface` with a hairline. The person's own `mine` colour is not used: the person wrote none of it.
- Day dividers and times are as in the conversation.
- `reply_to` draws a one-line quote above a reply when the message it answers is not the bubble right before it.
- An ack stays a normal bubble.
- A `status` (`progress`, `done`, `failed`, `needs_input`) is a small chip under the bubble.
- An outcome other than `delivered` is a footnote under ours.
- A room `pass` is a centred line, "OrchardBot passed" / "OrchardBot 跳过".
- A board item tag is the existing quiet note above the text.
- Attachments are file chips.
- A sub-session thread: our briefs and later messages on the right; its results, failures and interruptions on the left, as bubbles
  with their full summary. "Needs the person" shows as a centred line, "Waited for you" / "等过你的回答", with a link to the
  sub-session, where the request is.
- A subagent thread: the task prompt on the right, and its result on the left (or the running line "Working · 3 min").

### 3.4 Read-only behaviour

- There is no composer.
- The footer is one quiet line: "This is between OrchardBot and Press Officer. To ask something, write to OrchardBot." /
  "这是 OrchardBot 和 新闻发言人 之间的对话。有事请在 OrchardBot 的对话里说。" The bot name is a button that closes the thread and focuses the composer.
- For a sub-session or subagent, the footer button is instead "Open the sub-session" / "打开子会话": there the person *can* write.
- Text is selectable. Copy, quote, and "Show in Trace" are on each bubble's menu (long press or right click).
  There is no edit, retry, or delete.

### 3.5 Search

- A find field opens from the header's menu, or with ⌘F while the thread has focus. It matches bubble text in the loaded thread,
  highlights matches, and steps with ↑/↓ and "2 / 5".
- The conversation's own timeline search (`timeline.search`) also finds text inside exchanges. A hit reveals its marker (2.2 rule 5),
  shows "1 match" on it, and opens the thread scrolled to the hit.

### 3.6 Link to Trace

"Show in Trace" (header or bubble) opens the existing Trace at the entry of that message: the frame input or the tool call. This uses the
same target mechanism as `timeline.letter.goTo`. Trace keeps the raw frames, guidance lines and tool arguments, so diagnosis loses nothing.

### 3.7 Long histories

- The thread is a view over the bot's loaded timeline (section 4), so it pages with it. At the top, "Load earlier" asks the
  conversation's existing history paging for older pages until it finds older messages of this counterpart, or the history begins
  ("Start of this conversation" / "对话从这里开始"). Each request is one page; the thread never preloads the whole history.
- The bubble list renders a window of the 200 most recent bubbles. Scrolling up past the window adds the next 200.
- After a handoff (succession), the chain's earlier sessions page in the same way the conversation does.

## 4. Where the data comes from

**No new protocol read for this step.** Both directions of every exchange this bot takes part in are already in its own timeline:
- what it sent: the `message` and sub-session tool calls, with arguments and results (`messageId`, `outcome`, `sub_session_id`);
- what it received: the frames the Relay wrote from the message record (`[Message from X · m… · reply to m…]`, room turns,
  sub-session updates). The Controller writes them from records, never from model text (bots design 3.5), so they can be trusted for identity.

`exchangeEvents` extracts them, and `twoPartyThread(entries, counterpart)` orders and pairs them. Both are pure, and the timeline and
the thread share them. Other data comes from what the page holds already:
- names and avatars: bot names and pictures from the Window groups (`accountAssistants`, `BotPicture`);
- sub-session titles and states: the Relay's Teams (`taskView`, `delegated-work.ts`);
- subagent descriptions and states: the child list (`children.ts`, `child-transcript.ts`).

What this deliberately does not show, and when a read would be needed:
- **Exchanges this bot did not take part in** (X with Y). They are not threads of this conversation. They show in X's conversation.
- **A counterpart's text that is not in our timeline yet.** A held message, or one cut at 300 characters with a `read_bot` pointer,
  shows as it reached us. The thread never fetches the other side's session.
- **A whole thread without paging the timeline.** If threads grow long enough that paging hurts, a Relay read
  `GET /v1/remote/bots/<a>/messages?with=<b>&before=<cursor>`, served from the message records the Relay already keeps for delivery,
  is the follow-up. It would be an open item, not part of this step.

Inbox frames that combine several deliveries in one input (bots design 3.2) are split by `parseTaskInputs` as today. Each delivery is
its own event.

## 5. Identities for sub-sessions and subagents

Both are the parent bot's own work, so they wear the **parent's avatar recipe** (shape, colour and gaze from `avatarWith`). Each is
marked as a different kind in two ways: how the body is drawn, and a kind badge. The `AssistantAvatar` gains a `kind` prop
(`bot` | `sub_session` | `subagent`). It keeps every mood, motion and size rule.

| Kind | Body | Badge (40 % of the size, bottom right, 1.5 px `surface` ring) | Label beside the name |
|---|---|---|---|
| Bot | the recipe, filled | none (presence dot where used) | its role |
| Sub-session | the recipe filled with its colour mixed 45 % into `surface`, a 1.5 px stroke in the full colour, eyes kept | a branch glyph on `text-secondary` | "子会话 · 新闻发言人" / "sub-session · Press Officer" |
| Subagent | the recipe outlined only: a 2 px stroke in its colour, no fill, eyes kept | a spark glyph on `text-secondary` | "子代理 · Explore" (its agent type) |
| Room | a `fill-strong` rounded tile holding two members' avatars at 60 % | none | "房间 · 4 位成员" |

- Under 20 px (the marker's 16 px), the badge is dropped and the body style alone carries the kind. The words of the marker
  already say it.
- The working mood and the needs-you pop follow the child's state through `delegated-work.ts`, the rule the fold and the halo use (P16, P17),
  so the marker, the thread header and the delegated-work fold never disagree.
- The delegated-work fold rows (P17) gain the same small avatar in front of their names. Nothing else in the fold changes.
- A routine's run (W20) is not shown as a sub-session here: it stays under its routine.

## 6. What it does not change

- **Trace** keeps every frame, tool call, argument and guidance line exactly as today. It is where diagnosis happens.
- **Replica Inspector** is unchanged. Exchanges are a presentation of replica entries, never new entries.
- **Protocol, Relay, Controller.** No change to frames, the message tool, delivery order, reply rules or `TaskView`.
- **The Activity run (V4)** keeps standing instructions, routines, the work log and item and chief changes. Only assistant messages
  move to markers.
- **The delegated-work fold (P17)** and the sidebar nest (V14) keep their rules.
- **The answer and avatar rule for a delegated bot's reply (V12)** is unchanged.

## 7. Tests

**Unit** (`agent-client`, mock entries, each test well under 300 ms):
- `exchanges.test.ts`: every row of the section 1 table reads to the right counterpart and direction. Model text that looks like a
  frame never makes an event (quoted `(`Message from…`). `reply_to` and `messageId` pair an ack, a reply and a final answer.
  A subagent's call and its result are one event that changes state.
- `exchange-markers.test.ts`, vectors in `testing/exchange-vectors.ts`:
  - placement: in at the top of a turn, out before its answer;
  - merging by counterpart, with en and zh wording, one direction and both;
  - quiet turns join and a turn with an answer ends the run;
  - the stack of three and "and N more";
  - failed and held sends never merge;
  - `revealed` keeps search and Trace targets apart;
  - stable keys when a marker grows;
  - 1 000 events fold once, with unique keys.
- `two-party-thread.test.ts`:
  - order;
  - the reply quote only when the message it answers is not adjacent;
  - a room pass line;
  - sub-session briefs on the right and results on the left;
  - paging asks for one more page until the start.
- `activity-runs.test.ts`: an assistant message no longer joins an Activity run, and a run stops at a marker. This is the V4 change.
- `AgentTimeline.exchanges.test.tsx` (jsdom):
  - a marker is a button that opens the thread;
  - the work disclosure no longer lists the collapsed calls;
  - the unread dot clears on open.

**Component (browser)**, `e2e/components/two-party-threads.spec.ts` on a fixture page `e2e/fixtures/two-party-threads.tsx`, built on
builder states with no Relay or Controller:
- phone 320 and 390, and desktop 1280, each in light and dark, in Chromium and WebKit;
- the markers: one line, centred, 44 px hit area on a coarse pointer, the name truncates before the verb, no overflow at 320;
- the stack and "and N more", and the warning marker;
- the thread: a sheet on the phone with a closing swipe and Back, and the side pane on the desktop;
- the header avatars and the "只读" badge, no composer, the footer button;
- search steps through matches, and "Show in Trace" lands on the entry;
- the identities at 16, 24 and 32 px, with the badge dropped under 20 px;
- contrast of the marker text and the badge on `ground` and `surface` in both themes (K3).

**E2E flows** (`agent-e2e/flows`, scripted provider): extend E15 so that one bot asks another, the asking bot's conversation shows
"Message to" and then "Message from" markers, and the thread shows both messages in order. This runs at the end of the build step.

Mutation checks for the new clauses:
- markers never merge across an answer;
- a failed send merges;
- the sheet renders a composer.

Each must turn a test red.

## 8. Build order (when approved)

1. `exchanges.ts`, `exchange-markers.ts` and `two-party-thread.ts`, with their vectors (unit).
2. The `kind` prop on `AssistantAvatar`, and the fixture page.
3. The marker row in `AgentTimeline`; the work disclosure filter; the V4 change.
4. The thread sheet and pane, with search, Trace, paging and unread.
5. Component spec and E15 extension. New design clauses go in `conversation-column.md` and `bot-presence.md` (one file per component).
