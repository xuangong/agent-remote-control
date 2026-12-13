# IM-standard audit: measured gap list (item 72, with item 73)

Status: measured on 2026-12-12 at release 0.3.51 (commit `0daf9860`). Remediation has not started. The list drives one remediation round.

## How it was measured

- **Stack.** This checkout's `pnpm local` instance on the Mac: the Node Relay, the development Controller, and real Claude Code and Codex sessions. The measured chats are three assistants made with New assistant:
  - Gummies: Claude, about 70 rows.
  - Muffin: Claude, about 10 long rows.
  - Bun: Codex, no messages.
  History was added through the page and through `agent-remote-controller-dev session send`.
- **Browsers.** Headless Playwright with Chromium and with real Apple WebKit. Each browser ran two layouts:
  - desktop, 1440 × 900;
  - phone, 390 × 844, touch, `isMobile`.
- **Scripts.** The scripts are under `.tmp/audit/` and are not committed.
  - `audit.mjs`: every area in sequence.
  - `switch.mjs`: chat switches, timed frame by frame inside the page.
  - `scroll-unread.mjs`: reading position, arrivals while scrolled up, and unread.
  - `firstsend.mjs`: WebSocket and HTTP traffic around a first send.
  - `resume.mjs`: 4× CPU throttling and a frozen page.
  Times are measured inside the page (`performance.now()` from the click, or from the document's `responseEnd`) unless they are labelled as wall-clock time.
- **Production.** The site answers 401 without a session, so the only read-only check possible was the status code. The production numbers in this audit come from smoke M1.
- **Not measured.**
  - A real iPhone. WebKit at phone size is the closest stand-in.
  - Real push delivery and the iOS app badge. These were read from the code.
  - History longer than one 100-row page.
  - A real suspend of the PWA. CDP freeze kept the WebSocket alive, so that run was inconclusive. Smoke M7 covers hidden pages and dropped connections.
- **Two notes on the setup:**
  - The local runner exited about 10.6 minutes after each `pnpm local up`, four times. The Relay closed the uplink with `client_closed`. This happens only in this session's environment and is not a product gap.
  - Playwright's `setOffline` does not cut an open WebSocket in WebKit, so the offline rows use Chromium.

## How established IM apps behave (the bar)

| Area | WeChat, Telegram, iMessage, Slack |
|---|---|
| Opening a chat | The latest messages show at once from local storage, at the bottom, with no skeleton on reopen. A chat never opened on this device loads from the server in well under a second, whether or not the other side is online. |
| Scroll | Each chat keeps its position. A message that arrives while you read older ones does not move the view; a "new messages ↓" pill with a count appears. |
| Sending | The bubble appears instantly. A clock icon or "sending" lasts under a second online, then a sent tick, then delivered or read. Offline, the message waits with a clock and leaves by itself on reconnect. Failure shows a red mark with retry. |
| Unread | Only the other side's messages count. Your own message from another device never makes a chat unread, and reading on one device clears it on all. On opening, a "new messages" divider marks the first unread message. Telegram, WeChat and Slack show per-chat counts plus a total on the app icon and in the title. |
| Presence and typing | "typing…" or an online/last-seen state in the header and the row, live within about a second. A stale state is never shown as current while you are offline. |
| Sync, offline and reconnect | A persistent "Connecting…" or "Waiting for network…" title in every screen within about 1 s of losing the network. It clears on reconnect, and catch-up is invisible. |
| Notifications | Sender plus a message preview (configurable), grouped per chat, with a numeric badge. |
| History and search | Infinite scroll back. Global search over message text across all chats (Telegram and Slack are server-side; WeChat and iMessage are on-device). |
| Switching chats | Under 100 ms between chats already seen. Back keeps the list position. |
| First paint and latency | A cold start of the native app shows the chat list in under 1 s on a phone. Interaction responds within one frame or two. |

## What already meets the bar (measured)

| Area | Measurement | Where |
|---|---|---|
| Reopen to first row (device store) | **Desktop:** median of 5 is 66 ms in Chromium and 129 ms in WebKit. **Phone:** 62 ms in Chromium and 130 ms in WebKit. No scroll jumps after paint in any run. | `audit.mjs`, step `reopen-x5` |
| Switching between chats seen in this page or device | 15–88 ms in every browser and layout, including after a reload. Each switch paints in a single frame. | `switch.mjs` |
| Chat list | 140–240 ms after the document arrives. At 4× CPU it is 417 ms wall-clock for a cold start. | `audit.mjs` `cold-load`, `resume.mjs` |
| Optimistic send | **Bubble:** 24–56 ms. **"Sending…":** clears in 100–270 ms and becomes the time. **Working:** "Gummies is working · 4s" with dots in the conversation at 145–167 ms, and "Working on it" in the row at 0.5–0.6 s. | `audit.mjs` `send`, `send2`; [working indicator](assets/2026-12-12-im-audit/desktop-working-indicator.png) |
| Arrival while scrolled up (desktop) | The view stays where it is. A "Back to latest ↓ 2" pill with a count appears. | `scroll-unread.mjs`; [screenshot](assets/2026-12-12-im-audit/desktop-arrival-while-up.png) |
| Reading position across switches (desktop) | Scrolled 1,300 px up, switched away and back: the same 1,300 px and the same first visible row. | `scroll-unread.mjs` |
| Reconnect after offline | A message sent offline leaves 230 ms after the network returns, and the reply follows normally. | `audit.mjs` `offline` (Chromium) |
| Draft per chat | A draft typed on the phone stayed in that chat's composer and row ("Draft …"). | video frame, `run-chromium-phone` |

## Gaps, grouped by cause

Severity:
- **blocks**: the person cannot get what they came for in IM time.
- **annoys**: works, but differs visibly from every IM app.
- **polish**: small.

### Cause A: opening a chat waits for its assistant's runtime

**A1. A chat that is not on this device opens to skeleton bubbles for 1–9 s or more, and the header says "Dormant".** Severity: **blocks** on the phone, annoys on desktop.
- **Expect:** history from the server in under 1 s, whatever the other side is doing.
- **Ours:** first open in a new browser context, from the click to the first visible row:

  | Chat | Chromium desktop | Chromium phone | WebKit desktop | WebKit phone |
  |---|---|---|---|---|
  | Gummies | 1,231 ms | 5,142 ms | 2,985 ms | 8,623 ms |
  | Muffin | 1,184 ms | 8,371 ms | 9,121 ms | 8,299 ms |

  - Two earlier runs did not paint within 8 s at all: WebKit desktop Gummies and Chromium phone Muffin.
  - In `scroll-unread.mjs` on WebKit phone, the skeleton was still there about 6 s after the click ([screenshot](assets/2026-12-12-im-audit/phone-first-open-skeleton.png)).
  - Each open sends a `session_attach` to the Controller, which starts the native runtime (`open` about 910 ms, `start` about 590 ms, from `session_open_completed` in the Controller log). The rows arrive after that.
- **When the owner meets it:**
  - a chat not opened recently on that device: `ReplicaCache` keeps 6 conversations, `keepRecent` 3;
  - a new phone or a cleared PWA;
  - a sub-session or staff chat opened for the first time.
- **Rule:** reading history never waits for a runtime.
  - Paint from the Relay journal or from the Host's stored history first.
  - Attach the runtime only to send, or attach it in the background.
  - A dormant assistant is a presence state, never a loading state.

**A2. Presence words in the header leak runtime internals.** Severity: polish.
- **Ours:** "Dormant" shows while the rows load.
- **Expect:** the header shows the person's state (online, working, last active …), never the transport's.
- **Rule:** the same as A1. Header presence comes from the bot's presence record only.

### Cause B: read state is not derived from what was on screen

**B1. Your own message, sent from another device, marks the chat unread before any reply.** Severity: **annoys**.
- **Expect:** your own messages never make a chat unread.
- **Ours:** the latest reply had been seen. The owner then sent from the command line, the stand-in for another device, while the chat was not open. The unread dot appeared 1.4–2.2 s later, with the row still showing the old reply or "Working on it":

  | Run | Dot after | Row showed |
  |---|---|---|
  | Chromium desktop | 1,890 ms | "PONG164" |
  | Chromium phone | 1,375 ms | "Working on it" |
  | WebKit phone | 2,187 ms | — |
  | `scroll-unread` WebKit phone | 1,402 ms | "ARRIVAL" |

  Evidence: [phone screenshot](assets/2026-12-12-im-audit/phone-unread-own-message.png).
- **Likely mechanism:** `bot-roster.ts:196` asks `unread(owner, replyAt)` for the latest reply. A reply that arrived while the chat was open is not counted as read until a later event re-evaluates it. The new turn makes the roster re-project, and the stale comparison then shows.
- **Rule:**
  - The read position advances whenever a row is rendered on screen in the focused, visible chat.
  - Unread is computed only from the other side's rows after that position.
  - A send from any of the owner's devices moves the read position to that send.

**B2. No "new messages" divider when opening an unread chat.** Severity: annoys.
- **Ours:** 0 `.lab-first-unread` elements after opening an unread chat, in all four runs.
- **Rule:** the conversation opens at the first unread row (or the latest, if fewer than a screen) with a divider. The divider is the same read position as B1.

**B3. Unread is a dot only.** Severity: polish. The app badge and the title carry no count, and the title stayed "Muffin · Orchard" with an unread chat.
- This is the decision recorded in the 2026-11-22 audit ("a dot, never a number").
- Kept unless the owner wants Telegram-style counts.
- If changed, the rule is one number per chat (other side's rows after the read position), summed for the app badge and the tab title.

### Cause C: connection state is not part of every screen

**C1. Going offline shows nothing on the phone, and only after 5.2 s in the desktop sidebar footer.** Severity: **annoys**.
- **Expect:** "Waiting for network…" or "Connecting…" in the title of whatever screen is open, within about 1 s.
- **Ours:**
  - Chromium desktop: "Offline. Showing saved chats." appeared at 5,203 ms, in the chat list's footer only.
  - Chromium phone, inside a conversation: no indicator in 20 s ([screenshot](assets/2026-12-12-im-audit/phone-offline.png)).
  - The page received the `offline` event and did not react to it.
- **Rule:**
  - One connection state, shown in the top bar of every screen (list, conversation, settings).
  - It is driven by `online`/`offline` events and the socket heartbeat.
  - It is shown within 1 s.

**C2. While offline, statuses stay "live".** Severity: annoys.
- **Ours:** the conversation header kept saying "Working" with a working dot for 20 s offline ([screenshot](assets/2026-12-12-im-audit/phone-offline.png)).
- **Expect:** a status that cannot be confirmed is shown as last known ("last seen …"), not as current.
- **Rule:** every live status carries its freshness. Without a connection it is rendered as the last known state.

**C3. A message sent offline says "Sending…".** Severity: polish.
- **Ours:** the composer stays enabled (good), and the bubble says "Sending…" until reconnect.
- **Expect:** the IM clock: "Waiting for network", leaving by itself.
- **Rule:** the send state's words come from the connection state as well as the send state. `describe()` in `agent-client/src/replica/send-state.ts` gains a `waiting` reason.

### Cause D: search reaches names, not messages

**D1. Global search does not find message text.** Severity: **annoys**.
- **Ours:** ⌘K, or Search on the phone, for "Shannon", a word in a Gummies reply 20 minutes old. Desktop found only actions, groups and assistants. Phone said "No results".
- **Expect:** Telegram, Slack, WeChat and iMessage all find old messages across chats.
- The 2026-11-22 decision deferred this pending a Relay index. In-chat search (⌘F) works.
- **Rule:** one search over every chat's text, with results that open the chat at the match. It uses a Relay full-text index fed by the journal, plus device-store matches while offline.

### Cause E: notifications and badges carry no content

From the code; push was not delivered in this run.

**E1. A push says only "Chief needs you" or "Builder finished", with no preview.** `app-shell/push-worker.ts` says "with no other text". Severity: annoys.
- **Expect:** the sender plus the start of the message, with a privacy switch to hide previews.
- **Rule:** a notification carries the same sentence the chat row shows (`lab-bot-sentence`), under a "show previews" setting (default on). Web Push payloads are encrypted end to end.

**E2. The app badge is a dot, with no count.** `push-events.ts` sets the badge dot. Severity: polish. Same rule as B3.

### Cause F: the first-paint path has no guard against slow growth (item 73)

**F1. Smoke M1 Claude revisit: 261 → 278 → 285 ms over 0.3.49 → 0.3.51. Codex: 266 → 267 → 270 ms.** Severity: polish today, because the budget is 300 ms. Without a guard it will cross the budget.

What each release added to the path, from the diff, the build and the probe code:
- **What M1 times.** From the document's `responseEnd` to the observer's first row (`smoke/lib/probe.ts:88-106`). It runs behind a 300 ms RTT proxy with 2 % loss, and takes **one sample** per run.
- **0.3.49 → 0.3.50.** No client change on the path: two routine strings and `RoutinesList.tsx`. The App chunk grew by 34 B. Yet M1 rose by 17 ms, which points to run-to-run noise.
- **0.3.50 → 0.3.51.** Small main-thread additions while the first rows render:
  - `useSharedFeeds.ts:~64-77`: a new subscription that runs `JSON.stringify` over the bot sessions' states on each push.
  - `useAttentionAndRoster.ts:~195-207` and `bot-roster.ts:~180`: `subSessionLive` on each roster projection.
  - `ConversationSurface.tsx:~83-100`: `deviceSyncTrace.observe` on each stage change.
  - Each is well under 1 ms. The App chunk grew by 0.94 KB gzip. There is no new eager import and no new IndexedDB read. Trace and the Inspector stay lazy.
- **Size against the budget.** The App chunk is **607.5 KB gzip, 2.04 MB raw: 99.6 % of its 610 KB budget.** WebKit's reopen is about 2× Chromium's (129 vs 66 ms), and parsing a 2 MB chunk is the likely difference on an iPhone.
- **Rules:**
  1. M1 reports the median of 5 or more revisits and fails on the median, compared against the previous release with a 20 ms tolerance.
  2. A budget on the bytes fetched before the first row (entry + App + locale + start chunks), with a ceiling that only falls, like the stylesheet budget.
  3. Work that is not needed for the first rows starts after them: the shared-feeds subscription and the roster re-projection. Re-projection runs at most once per animation frame.

### Cause G: smaller observations

- **G1. On the phone, a chat's scroll position after leaving and coming back was not verified.** Desktop keeps it (see above). On the phone, the test chat was still a skeleton (A1), so this needs a rerun once A1 is fixed. Severity: not yet known.
- **G2. History beyond one page was not exercised.** Every chat had fewer than 100 rows. `ConversationTimeline` loads older pages on scroll, and E-flows cover it. A remediation slice should time a 500-row chat.
- **G3. Presence after a send from another device.** The row showed working at 2.6–3.4 s. This is within the 2.7 s target of item 70 on two runs, and over it on one.

## Top five

1. **A1**, blocks: a chat not on this device shows skeleton bubbles for 1–9 s or more, because history waits for the runtime to start. Phones are hit hardest (5–9 s in WebKit and Chromium).
2. **C1 and C2**, annoys: offline shows nothing on the phone and only a footer after 5 s on desktop, while headers keep saying "Working".
3. **B1 and B2**, annoys: your own message from another device turns the chat unread, and opening an unread chat has no "new messages" divider.
4. **D1**, annoys: global search finds names but no message text.
5. **F1**, item 73: no client change explains the M1 rise; one sample per run is noise. The App chunk is at 99.6 % of its budget, and nothing stops it growing.

## Remediation slices (parallel, disjoint files)

| Slice | Gaps | Owns (no other slice edits these) | Test layer |
|---|---|---|---|
| R1: history without the runtime | A1, A2 | `agent-client/src/client/remote-session-client.ts` (open path), `agent-remote-lab/src/conversation/conversation-connections.ts`, the Controller's session open (`agent-controller` history read before attach), Relay journal read if needed | Unit for open ordering; seam S3/S6; E-flow: first open of a dormant bot paints under 1 s; WebKit phone |
| R2: read position | B1, B2 (and B3 if the owner wants counts) | `agent-remote-lab/src/kernel/bot-roster.ts` (unread), `session-reads` client and Relay route, the first-unread divider in the timeline | Unit vector tables; E12-style flow with two devices |
| R3: connection state everywhere | C1, C2, C3 | `GatewayController.tsx` connection source, one top-bar indicator component, `agent-client/src/replica/send-state.ts` `describe` words and locales | Unit; component (browser) fixtures offline and online; WebKit phone |
| R4: message search | D1 | Relay journal index (agent-relay-core, cloudflare store), `/v1/search` route, the command palette's results | Contract fixture for the route; unit; one E-flow |
| R5: notification content | E1, E2 | `app-shell/push-worker.ts`, `push-events.ts`, `kernel/app-badge.ts`, the Relay push payload, a Settings switch | Unit; push fixture |
| R6: first-paint guard (item 73) | F1 | `agent-e2e/smoke` M1 (median, comparison), `bundle-budget.ts`, deferral in `useSharedFeeds.ts` and `useAttentionAndRoster.ts` | Smoke M1 x5; build budget check |

- R2 and R3 both touch conversation chrome. R2 owns the timeline divider and R3 owns the top bar, so they do not share a file.
- R1 and R6 both touch the open path. R6 edits only the hooks named in its row, after R1's change to the open ordering. If both run at once, R6 rebases on R1.
- Re-measure after the round with the same scripts, adding the A1 table on a real iPhone.

## Obvious one-line fixes

None found. The 30 s "Sending…" seen in the first pass was the probe's own fault: a Playwright locator waited for its 30 s default on an element that does not exist. It is not a product bug.

## Re-measure 2026-12-12

Measured on 2026-12-12 between 22:12 and 23:07 (UTC+8) at release 0.3.53 (commit `29493213`), after the IM round (R1–R7, item 81) shipped in 0.3.52 and 0.3.53.

### Setup

- **Stack.** This checkout's `pnpm local up`, journals on by default. Three new assistants:
  - Berry: Claude, about 40 rows; chat A.
  - Biscuit: Claude, 133 rows by the end (60 short turns added for G2); chat B. Its reply contains the made-up word "Quillmarsh" (the search term).
  - Cloud: Codex, no messages.
- **Browsers.** The same four combinations: Chromium and real Apple WebKit, desktop 1440 × 900 and phone 390 × 844. The offline rows use Chromium only, as before.
- **Dormant first open.** Before each `audit.mjs` and `switch.mjs` run, `sleep.mjs` put Berry and Biscuit to sleep, so every first open measured a dormant assistant on a new device.
- **Probe changes.** These are on this branch:
  - `audit.mjs` uses the shipped selectors: `.agent-unread-divider` for the divider and `.lab-command-input` for the palette.
  - Its offline check also matches "Waiting for network".
  - New probes: `sleep.mjs`, `phone-position.mjs`, `history.mjs` and `rows.mjs`.
  - The `history` step of `audit.mjs` scrolls to `scrollTop` 0, which is the latest row in the column-reverse timeline. Use `history.mjs` instead.
- **Setup noise.**
  - The local runner exited about 13 minutes after each `up`, five times, as in the first audit. Results taken while it was down were discarded and rerun: the Chromium phone search at 22:22, and the reply to an offline send.
  - The development Host is named "Dev · <instance id>", so the id seen in some texts is this instance's name, not a leak.
- **Not measured.**
  - A real iPhone.
  - Push delivery. E1 and E2 were read from the code.
  - Smoke M1 itself.

### Gaps: then and now

| Gap | 0.3.51 | 0.3.53 | Verdict |
|---|---|---|---|
| **A1** first open on a new device | 1,184–9,121 ms to the first row; skeleton for 6 s on the WebKit phone | Dormant assistants, first click, `switch.mjs` 22:28–22:30. **Chromium:** desktop 130 / 80 ms, phone 118 / 49 ms. **WebKit:** desktop 146 / 90 ms, phone 131 / 53 ms. `audit.mjs` `open-A-cold`: 134–156 ms. No skeleton. | **Closed.** Still needs the real iPhone table |
| **A2** "Dormant" in the header while loading | "Dormant" shown | The header shows "Online", or "Waiting for network…" offline. The list's presence mark still says Dormant, which is correct. | **Closed** |
| **B1** your own message makes the chat unread | Dot 1.4–2.2 s after an owner send | **Still open.** Details below. | **Open** |
| **B2** no "New messages" divider | 0 dividers | The "New messages" divider stands before the unread reply ([screenshot](assets/2026-12-12-im-audit/remeasure-desktop-new-messages-divider.png), Chromium desktop 22:16). In the other runs no reply was unread at the moment of opening, because the dot came from B1, so no divider is correct there. | **Closed** |
| **B3** counts | A dot; the title has no count | The app badge is now a number (R5). The tab title still has none: "Biscuit · Orchard" with Berry unread. Badge and title now disagree. | Decided: desktop tab title count, in S1 |
| **C1** offline indicator | 5,203 ms, desktop footer only; phone shows nothing in 20 s | "Waiting for network…" in the conversation title after 3–4 ms, in the Chromium desktop rerun at 22:40 and on the Chromium phone at 22:21 ([desktop](assets/2026-12-12-im-audit/remeasure-desktop-offline.png), [phone](assets/2026-12-12-im-audit/remeasure-phone-offline.png)). The old footer is still there too; see N3. | **Closed**, with a leftover |
| **C2** statuses stay live offline | The header said "Working" for 20 s | The header shows the connection state and the row marks turn grey. The Details panel still says "Online · Since 10:13 PM" and offers "Let it sleep" while offline (same desktop screenshot). | **Partly open** (N4) |
| **C3** "Sending…" offline | "Sending…" | The bubble says "Waiting for network". It leaves 211 ms (phone) and 254–873 ms (desktop) after the network returns, and the reply follows. | **Closed** |
| **D1** message search | Names only | ⌘K "Quillmarsh" finds two Biscuit messages, with the word highlighted and "Searched back to 12 Dec". Results in 316 ms (WebKit desktop, 22:25) and 334 ms (WebKit phone, 22:27) ([screenshot](assets/2026-12-12-im-audit/remeasure-search-message-text.png)). | **Closed** |
| **E1** push content | "Chief needs you" | From the code: `push-worker.ts` puts the chat row's sentence in the body, and the Relay leaves it out while the device hides previews. | **Closed** (code) |
| **E2** badge | A dot | From the code: `app-badge.ts` sets the number of unread chats, and the service worker sets the number each push carries. | **Closed** (code) |
| **F1** first-paint guard | One M1 sample; App chunk at 99.6 % of 610 KB | **M1:** takes the median of 5 revisits (`m1-bad-network.ts`). **Size:** the App chunk is 601.2 KB gzip of its 616 KB budget (97.6 %); the entry is 66.6 of 70 KB. **Reopen median of 5:** Chromium 47 / 46 ms (was 66 / 62), WebKit 117 / 116 ms (was 129 / 130). | **Closed**. The headroom is 14.8 KB |
| **G1** phone position after a switch | Not measurable (A1) | Kept on both engines, `phone-position.mjs` 22:40. **Chromium:** 1,300 → 1,300 px. **WebKit:** 1,258 → 1,258 px. Same first visible row ([screenshot](assets/2026-12-12-im-audit/remeasure-phone-position-returned.png)). | **Closed** |
| **G2** history beyond one page | Not exercised | `history.mjs` 23:03, 133 rows. The older page loads by itself about 0.8 s into scrolling up, on Chromium desktop and WebKit phone, and the start of the chat is reached. | **Closed**, with a leftover (N5) |
| **G3** presence after a send from another device | 2.6–3.4 s | The row shows "Working on it" after 1,504 ms (Chromium desktop), 2,362 ms (WebKit desktop), 3,751 ms (WebKit phone), 4,416 ms (Chromium desktop) and 4,947 ms (Chromium phone). | **Open**: over 2.7 s in 3 of 5 |

**B1 in detail.** The owner sends to Berry from the command line while another chat or the list is open.

- **`audit.mjs`.**
  - The dot appeared before any reply in three runs, with the row saying "Working on it":
    - Chromium phone, 1,403 ms, 22:20;
    - WebKit desktop, 1,659 ms, 22:25;
    - WebKit phone, 1,422 ms, 22:26.
    - [Phone screenshot](assets/2026-12-12-im-audit/remeasure-phone-unread-own-message.png).
  - In one clean Chromium desktop run (22:16), the dot came correctly with the reply, at 9,488 ms.
- **`scroll-unread.mjs`, 22:34–22:38.** All four combinations showed the dot 2.4–3.3 s after the send, still showing the old reply "ARRIVAL" or "Working on it".
- **The phones also leave a read reply unread.** The reply had arrived while the chat was open at its latest row, yet the chat was already unread (`unreadBefore: true`) when the owner left it. This is new and is named N7.

### New findings

| # | Finding | Evidence | Severity |
|---|---|---|---|
| N1 | **A dormant assistant's row says "No messages yet", with no time,** although its chat holds 40–133 rows. The rows also sort below chats with a time, so the order changes when an assistant sleeps. The text is the same at 0.5 s and at 8 s, in both engines, on desktop and phone. Opening the chat shows the full history (A1), so the list contradicts the conversation. | `rows.mjs` 23:06; [screenshot](assets/2026-12-12-im-audit/remeasure-dormant-rows-no-messages.png); `audit.mjs` `01-list` of every run with dormant assistants | **blocks** on the phone: the list is the phone's home screen |
| N2 | **A send in the seconds after an assistant goes to sleep is slow or refused.** Within about 5 s of "Let it sleep": **Chromium desktop:** the owner's bubble appeared only after 5,485 ms. **WebKit desktop, run one:** the bubble said "Waiting for Dev · …" and then "Waiting to send", and was sent after 6.1 s (9.6 s in the earlier run). The page's sockets closed and reopened 356 ms after Enter. **WebKit desktop, run two:** "Not sent · Retry" and "This agent does not take messages.", while the header said "Online". "Retry" also wraps as "Re / try". **Control:** 20 s after the sleep, the same send shows the bubble at 32 ms and is acknowledged at 375 ms. | `audit.mjs` STEPS=send 22:41–22:44; [screenshot](assets/2026-12-12-im-audit/remeasure-send-refused-after-sleep.png) | **blocks**: the message is lost unless retried |
| N3 | **Two connection indicators, with different words.** The R3 title says "Waiting for network…" (or "Connecting…" as a floating pill on the phone list). The old sidebar footer "Offline. Showing saved chats." still appears too, about 5 s later on desktop and at once on the phone list. This is UI left over from before R3. | [phone list](assets/2026-12-12-im-audit/remeasure-phone-two-connection-indicators.png), [desktop](assets/2026-12-12-im-audit/remeasure-desktop-offline.png) | annoys; remove the footer |
| N4 | **The Details panel stays live offline.** It shows "Online · Since …" and an active "Let it sleep" while the title says "Waiting for network…". This is the rest of C2. | [desktop](assets/2026-12-12-im-audit/remeasure-desktop-offline.png) | annoys |
| N5 | **"Load earlier activity" stays at the top of a fully loaded history.** The first message, "Today 22:10", is already shown under it. Infinite scroll loads older rows by itself, so the button is a leftover. | [screenshot](assets/2026-12-12-im-audit/remeasure-history-top-load-earlier.png) | polish; remove it once the start is reached |
| N6 | **Empty and untitled chats read inconsistently.** The same empty Codex chat reads "No messages yet" with a grey mark in one run and "Ready when you are" with a green mark in another. The ⌘K palette's Groups list shows a raw session id ("01a26a97-…") and first prompts as group names. | `audit.mjs` `01-list` and `12-search`, Chromium desktop 22:12 | polish |
| N7 | **On the phone, a reply read while its chat was open is unread after leaving.** See B1 above. | `scroll-unread.mjs` Chromium and WebKit phone, 22:34–22:36 | annoys |

**Unchanged and still meeting the bar.**

- **Warm switches:** 5–87 ms, one frame each.
- **Sending:**
  - the bubble shows in 20–51 ms;
  - "Sending…" clears in 130–460 ms;
  - "Working" shows in the conversation within 340–470 ms.
- **Arrival while scrolled up on desktop:** the view holds, and "Back to latest ↓ 1" appears.
- **Chat list on a new device:** 140–280 ms after the document arrives.

### Next round: slices with disjoint files

| Slice | Gaps | Owns | Test layer |
|---|---|---|---|
| S1: read position and row facts | B1, N7, N1, B3 (tab title count), and the empty-row wording of N6 | `agent-controller/src/session-replies.ts`: reply facts kept for dormant sessions, one stable `replyAt` per message. `agent-remote-lab/src/kernel/bot-roster.ts`: the unread and sentence projection. `app/useAttentionAndRoster.ts` and `kernel/shared-feeds.ts`: mark read while open and visible, and an own send moves the read position. The browser tab title shows the unread count, on desktop browser tabs only, as IM web apps do (owner decision, 2026-12-12). | Unit vector tables, including an own send from another device and a reply that arrives while the chat is open. Extend E47 with a dormant row that keeps its sentence. WebKit phone. |
| S2: sending across a sleep or wake | N2, G3 | The Controller's bot sleep and wake path, so that a send arriving mid-sleep wakes the bot rather than being refused. The client send path and `agent-client/src/replica/send-state.ts` words ("Waiting for <Host>"). The not-sent row layout (the "Retry" wrap). The presence publish latency on a remote send. | Seam test: a send during the sleep transition is delivered once. A component fixture for the not-sent row. An E-flow: sleep, then send at once, in Chromium and WebKit. |
| S3: one connection state | N3, N4 | Remove the sidebar footer "Offline. Showing saved chats." and the second phone pill, keeping the R3 title. The Details "Now" status card reads the connection state. | Component (browser) fixtures offline and online, desktop and phone. |
| S4: leftovers in the timeline and palette | N5, the palette part of N6 | `ConversationTimeline`'s "Load earlier activity" once the start is reached. `shell/CommandPalette.tsx` group labels: no raw ids. | Unit; component fixture. |

- B3 is decided (2026-12-12): the desktop browser tab title shows the unread count, as IM web apps do. It is part of S1.
- A1 still needs the real iPhone table.

### Obvious one-line fixes

None made. The "Retry" wrap in N2 may be a one-line `white-space: nowrap`, but it sits inside S2's not-sent row, so it is left to S2.

## Re-measure 2026-12-13

Measured on 2026-12-13 between 14:23 and 14:52 (UTC+8) at release 0.3.55 (commit `dcce53e4`), after IM round 2 (S1–S4) shipped in 0.3.54 and 0.3.55.

### Setup

- **Stack.** This checkout's `pnpm local up`, journals on. Three new assistants:
  - Acorn: Claude, about 45 rows; chat A.
  - Cloud: Claude, 124 rows (61 short turns added for G2); chat B. Its reply contains "Quillmarsh" (the search term).
  - Marble: Codex, one reply. Released at the end.
- **Browsers.** The same four combinations: Chromium and real Apple WebKit, desktop 1440 × 900 and phone 390 × 844. Offline rows use Chromium.
- **Order per combination.** `sleep.mjs` (Acorn and Cloud), then `rows.mjs` and `switch.mjs` on dormant assistants, `sleep.mjs` again, then `audit.mjs`. A second pass: `sleep.mjs` Acorn then at once `audit.mjs` with `STEPS=send` (N2), `scroll-unread.mjs`, `phone-position.mjs` on phones, and `history.mjs` on Cloud.
- **Two small probes, not committed:** offline for 10 s on the desktop chat and on the phone list, reading every connection text (N3, N4), and the ⌘K palette with an empty query (N6).
- **Setup noise.** The local runner exited about 12 minutes after `up` again, so `up` ran before each pass. The user's own Controller restarted once at 14:02 and took the instance with it; the chats were refilled after that, and no result comes from before it.
- **Not measured.** A real iPhone; push delivery; smoke M1.

### Gaps: then and now

| Gap | 0.3.51 | 0.3.53 | 0.3.55 | Verdict |
|---|---|---|---|---|
| **A1** first open of a dormant assistant on a new device | 1,184–9,121 ms | 49–146 ms | `switch.mjs`, first click on A / B, 14:24–14:45. **Chromium:** desktop 103 / 80 ms, phone 85 / 56 ms. **WebKit:** desktop 122 / 132 ms, phone 127 / 104 ms. `audit.mjs` `open-A-cold`: 143–163 ms. No skeleton. | **Closed**, holds. Real iPhone still open |
| **A2** "Dormant" in the header | shown | "Online" | "Online" or "Waiting for network…" | **Closed**, holds |
| **B1** own message makes the chat unread | dot 1.4–2.2 s after the send | dot 1.4–3.3 s after the send, before any reply | The dot comes with the reply, never before it. `audit.mjs` `unread`: 7,213 ms (Chromium desktop), 7,503 ms (WebKit desktop), 8,266 ms (Chromium phone), 6,717 ms (WebKit phone), each with the reply "UNREAD" as the row's sentence. `scroll-unread.mjs` desktop: the dot at 6.4 s (Chromium) and 8.1 s (WebKit), with "SECOND". "Working on it" in between shows no dot. | **Closed** |
| **B2** "New messages" divider | 0 dividers | shown before the unread reply (Chromium desktop) | **0 dividers in all four combinations.** The row has the dot and the title counts "(1)", yet opening the chat shows "UNREAD" with no divider above it ([desktop](assets/2026-12-12-im-audit/remeasure2-desktop-open-unread-no-divider.png), Chromium 14:25; the same at 14:33 WebKit, 14:40 and 14:46 phones). The unread reply answers the owner's own send from the command line. | **Reopened** (N9) |
| **B3** counts | a dot | app badge a number; tab title none | The tab title reads "(1) Cloud · Orchard" while Acorn is unread (it was "Cloud · Orchard" before), in both engines ([desktop](assets/2026-12-12-im-audit/remeasure2-desktop-unread-title.png)). The phone layout in a browser shows "(1) Orchard" too. | **Closed** |
| **C1** offline indicator | 5,203 ms desktop; phone none | 3–4 ms | 2–3 ms in all four `audit.mjs` runs: "Waiting for network…" | **Closed**, holds |
| **C2** statuses live offline | "Working" for 20 s | header fixed; Details still "Online" | The Details read "Last known: Online, just now", "Let it sleep" is disabled, and row marks turn grey ([desktop, 10 s offline](assets/2026-12-12-im-audit/remeasure2-desktop-offline-10s.png)). | **Closed**, with N10 |
| **C3** "Sending…" offline | "Sending…" | "Waiting for network" | The bubble says "Waiting for network" and leaves 216–226 ms after the network returns (Chromium); the reply follows in 4.4–4.5 s. | **Closed**, holds |
| **D1** message search | names only | 316–334 ms | ⌘K "Quillmarsh" finds both Cloud messages, highlighted, "Searched back to 13 Dec": 332 ms (Chromium desktop), 313 ms (WebKit desktop and phone), 212 ms (Chromium phone). | **Closed**, holds |
| **E1**, **E2** push content, badge | — | closed (code) | Not re-read; no change in this round. | **Closed** (code) |
| **F1** first-paint guard | — | closed; reopen median 47 / 117 ms | Reopen median of 5, Chromium desktop 61 ms (51–71). List rows 149–208 ms after the document. | **Closed**, holds |
| **G1** phone position | — | kept | `phone-position.mjs` 14:43 and 14:49. **Chromium:** 1,300 → 1,300 px. **WebKit:** 1,258 → 1,258 px. Same first row. | **Closed**, holds |
| **G2** history beyond a page | — | 0.8 s per page | `history.mjs`, 124 rows: the older page loads by itself in 830–850 ms in all four, and the start ("Today 14:05") is reached. No "Load earlier activity" at the top. | **Closed**; see N8 |
| **G3** presence after a send from another device | 2.6–3.4 s | 1.5–4.9 s, over 2.7 s in 3 of 5 | The row turns working 2,240 ms (Chromium desktop), 2,520 ms (WebKit desktop), 2,217 ms (Chromium phone), 2,194 ms (WebKit phone) after `session send`. `scroll-unread.mjs`: "Working on it" at 1.9–2.1 s. | **Closed** against 2.7 s (4 of 4). Still about 2 s, not the half second a reverted commit aimed at |

### Round-2 findings: then and now

| # | 0.3.53 | 0.3.55 | Verdict |
|---|---|---|---|
| **N1** dormant row says "No messages yet" | blocks | Every dormant row keeps its last reply and time, at 0.5 s and 8 s, in all four: "Cloud · 2:23 PM · Astatine has the atomic number 85." Order no longer changes on sleep ([phone](assets/2026-12-12-im-audit/remeasure2-phone-dormant-rows.png)). | **Closed** |
| **N2** a send seconds after "Let it sleep" | bubble after 5.5 s; refused once | Sent about 6–8 s after "Let it sleep": the bubble shows after **1,977 ms** (Chromium desktop), **1,191 ms** (WebKit desktop), **1,869 ms** (Chromium phone), **1,601 ms** and **5,034 ms** (WebKit phone, two runs). The page sends nothing until then (`send_message` leaves at the same moment); then "Sending…", acknowledged in about 300 ms, reply follows. Never refused; no "Retry" seen. **Control** 25–40 s after the sleep: 24–43 ms. | **Partly open**: delivered now, but the bubble waits 1–5 s |
| **N3** two connection indicators | footer plus title | 10 s offline: the desktop shows only the title "Waiting for network…"; the phone list shows only the floating "Waiting for network…" pill. The footer is gone ([phone list](assets/2026-12-12-im-audit/remeasure2-phone-list-offline-10s.png)). | **Closed** |
| **N4** Details live offline | "Online · Since" and an active "Let it sleep" | "Last known: Online, just now", "Let it sleep" disabled. | **Closed**, with N10 |
| **N5** "Load earlier activity" at the start | shown | gone at the start of a 124-row history, both engines | **Closed** |
| **N6** empty chats and palette names | raw id in Groups | The empty-query palette lists Assistants "Acorn", "Cloud", "Marble", each "Ungrouped"; no raw ids ([palette](assets/2026-12-12-im-audit/remeasure2-palette.png)). No empty chat remained to re-read the "No messages yet" / "Ready when you are" wording. | **Closed** (palette); wording not re-measured |
| **N7** phone: a reply read while open is unread after leaving | open | **Still open on both phones.** Chat A open at its latest row (`fromLatest` 0), "ARRIVAL" arrives and shows; on leaving, the row is already unread (`unreadBefore: true`, Chromium 14:42 and WebKit 14:48) ([phone](assets/2026-12-12-im-audit/remeasure2-phone-read-reply-unread.png)). Desktop is right in both engines (`unreadBefore: null`). **Probe error, found by T1 (2026-12-13):** `scroll-unread.mjs` waited for any shown reply containing "ARRIVAL", and on the phone passes chat A already held the desktop passes' ARRIVAL, so the probe left about 3–5 s before the new reply arrived; that reply was rightly unread (Chromium desktop gives `true` too once an old ARRIVAL is in the chat). The probe now sends a word of its run only and fails if that reply never shows; with it, Chromium and WebKit phones read `unreadBefore: null`. | **Closed: probe error, not a product gap** |

### New findings

| # | Finding | Evidence | Severity |
|---|---|---|---|
| N8 | **"Back to latest ↓ 24" counts loaded history as new messages.** Scrolled to the start of Cloud with nothing arriving, the pill says 24, the rows the older page added. `ConversationTimeline` counts `entryCount − leftAt`, so any growth counts, older pages included. | `history.mjs` Chromium desktop 14:29 ([screenshot](assets/2026-12-12-im-audit/remeasure2-history-top-pill-24.png)); same count rule in all four | annoys: a count that contradicts the conversation |
| N9 | **An unread chat opens without its "New messages" divider** (B2 above). Dot and title say unread; the conversation does not. The case measured is the common one: the owner asks from another device, the reply lands while this device shows another chat. `firstUnreadEntry` looks only after the last prompt and needs the reply after the read position; S1's "an own send moves the read position" is the likely cause, not verified. **Cause found by T1:** the chat list keeps recent conversations mounted while parked, and a chat shown again reused the unread window of its first showing (`useUnreadAtOpening` took it once per agent); every showing is now an opening of its own (branch `im3-t1-read-divider`, E47d). | `audit.mjs` `open-unread-A` 0 dividers in all four, 14:25–14:46 | annoys |
| N10 | **The Details panel says the same state twice offline**: "Last known: Online, just now" under the name and again as the status-log heading, the second in green. The account icon also gains a red dot, a third offline mark beside the title (desktop and the phone's Me tab). | [desktop](assets/2026-12-12-im-audit/remeasure2-desktop-offline-10s.png), [phone](assets/2026-12-12-im-audit/remeasure2-phone-list-offline-10s.png), 14:51 | polish: duplicate markers |
| N11 | **The phone list keeps the last chat highlighted** after Back, like a desktop selection (Cloud tinted in the list). IM phone lists show no selection. | `audit.mjs` Chromium phone `06-unread`, 14:40 | polish |

**Unchanged and still meeting the bar.**

- **Warm switches:** 12–81 ms, one frame each, in all four (`switch.mjs`).
- **Sending online:** bubble 24–43 ms; "Sending…" clears in 210–250 ms; working in the conversation at 343–351 ms; the row at 349–552 ms (desktop).
- **Arrival while scrolled up on desktop:** the view holds and "Back to latest ↓ 2" appears, both engines.
- **Desktop reading position across a switch:** 1,300 → 1,300 px (Chromium), 1,295 → 1,295 px (WebKit).

### Next round: slices with disjoint files

| Slice | Gaps | Owns | Test layer |
|---|---|---|---|
| T1: read position on phones and the divider | N7, N9 (B2) | `app/useAttentionAndRoster.ts` and `kernel/shared-feeds.ts`: the phone layout marks a chat read while it is open and visible, as desktop does. `ConversationTimeline`'s `useUnreadAtOpening` and `agent-client/src/presentation/unread-divider.ts`: the divider stands before a reply that is unread, including the reply to an own send from another device. | Unit vectors: own send from another device then reply; reply while open on the phone layout. E47 extended on the WebKit phone. |
| T2: send right after a sleep | N2 | The client send path that holds the bubble until the runtime answers, and the Controller's sleep transition: the bubble shows at once and waits as "Sending…". | Seam test: a send during the sleep transition shows its bubble under 100 ms and is delivered once. E-flow E52 timed. |
| T3: pill count and duplicate marks | N8, N10, N11 | `ConversationTimeline`'s arrived count (only entries after the latest one the reader saw). The Details header and status log (one "Last known" line). The account icon's offline dot. The phone list's selected style. | Unit for the count; component fixtures offline and on the phone list. |

- A1 still needs the real iPhone table.
- The empty-chat wording of N6 needs one empty assistant in the next re-measure.

### Obvious one-line fixes

None made (the brief says fix nothing). N8's count may be a few lines in `ConversationTimeline.tsx`, but it is left to T3.

## Re-measure 2026-12-14

Measured on 2026-12-14 between 05:00 and 06:00 (UTC+8) at commit `1f08881c`: release 0.3.57 plus two gate-only commits. IM round 3 (T1–T3, items 92–94) shipped before it, together with mark read (item 98), the background-work line (item 97) and recovery after a Controller kill (item 95).

### Setup

- **Stack.** This checkout's `pnpm local up`, journals on. Four new assistants:
  - Puff: Claude, about 70 rows; chat A.
  - Bun: Claude, 116 rows (53 short turns for G2); chat B. One reply contains "Quillmarsh".
  - Bean: Codex, one reply. Its session was no longer loaded at the end (`session release` answered `released: false` after the restarts).
  - Sprout: Claude, created last and left empty (N6).
- **Browsers.** Chromium and real Apple WebKit, desktop 1440 × 900 and phone 390 × 844. Offline rows use Chromium.
- **Order per combination.** A fresh `up`, `sleep.mjs` (Puff, Bun), `rows.mjs`, `switch.mjs`, `sleep.mjs` again, then `audit.mjs`. A second pass after a fresh `up`: `sleep.mjs` Puff, at once `audit.mjs` with `STEPS=send` (N2), `scroll-unread.mjs`, `phone-position.mjs` on phones and `history.mjs` on Bun.
- **New probes, committed with this section:** `markread.mjs`, `bgline.mjs`, `recover.mjs`, `send-from-divider.mjs`, `arrival-up.mjs`, `send-flash.mjs` (see the README).
- **Setup noise.** The instance stopped about 10.7 minutes after every `up`: the Controller logged a graceful shutdown (`uplink_closed`, `client_closed`) and the runner left no exit line, so something outside the product stops it, as in both earlier rounds. Every pass therefore starts with its own `up`, and no result spans a stop. Each `up` is a Controller restart, after which each assistant posts a turn of its own ("Back after the restart; checking my ledger").
- **Not measured.** A real iPhone; push delivery; the E54 case where the CLI outlives the Controller (locally the runner ends the Controller's whole process group).

### Gaps: then and now

| Gap | 0.3.53 | 0.3.55 | 0.3.57 | Verdict |
|---|---|---|---|---|
| **A1** first open of a dormant assistant on a new device | 49–146 ms | 56–132 ms | `switch.mjs`, first click on A / B, rows painted. **Chromium:** desktop 93 / 70 ms, phone 82 / 77 ms. **WebKit:** desktop 129 / 120 ms, phone 127 / 104 ms. `audit.mjs` `open-A-cold`: 127–183 ms. No skeleton. | **Closed**, holds. Real iPhone still open |
| **A2** "Dormant" in the header | "Online" | "Online" | The header now reads **"Dormant" for 1.7–3.3 s** on each open of a sleeping assistant, then "Online" as the open wakes it (`bgline.mjs`: Chromium desktop 1.7 s, WebKit phone 2.3 and 3.3 s). This follows conversation-column W16 ("a dormant bot stays Dormant until its presence changes"). | **Changed**: the word flips under the reader; N13 |
| **B1** own message makes the chat unread | dot before any reply | dot with the reply | `audit.mjs` `unread`: the dot at 10,136 ms (Chromium desktop), 9,158 ms (WebKit desktop), 7,726 ms (Chromium phone), 8,546 ms (WebKit phone), each with "UNREAD" as the sentence. No dot while only the own message is there. | **Closed**, holds; see N17 |
| **B2** "New messages" divider | shown | 0 dividers (N9) | `open-unread-A`: **1 divider in all four** ([desktop](assets/2026-12-12-im-audit/remeasure3-divider-and-offline.png)). | **Closed** (T1) |
| **B3** counts | title none | "(1) Cloud · Orchard" | "(1) Bun · Orchard" (desktop), "(1) Orchard" (phone), both engines; the app badge follows (see Mark all read). | **Closed**, holds |
| **C1** offline indicator | 3–4 ms | 2–3 ms | 3–4 ms, "Waiting for network…", all four | **Closed**, holds |
| **C2** statuses live offline | header fixed | "Last known", sleep disabled | After 10 s offline the Details read "Last known: Online, just now" once, the status log only "Since 5:59 AM", "Let it sleep" is disabled, the account dot is grey ([desktop](assets/2026-12-12-im-audit/remeasure3-desktop-offline-10s.png)). | **Closed**, holds |
| **C3** "Sending…" offline | "Waiting for network" | leaves in 216–226 ms | Chromium: the bubble says "Waiting for network" and is delivered 217–229 ms after the network returns; the reply 5.6–5.9 s. | **Closed**, holds |
| **D1** message search | 316–334 ms | 212–332 ms | ⌘K "Quillmarsh": 327 ms (Chromium desktop), 228 ms (WebKit desktop), 231 ms (Chromium phone), 232 ms (WebKit phone). | **Closed**, holds |
| **E1**, **E2** push content, badge | closed (code) | not re-read | Not re-read. The badge is measured under Mark all read. | **Closed** (code) |
| **F1** first-paint guard | reopen 47 / 117 ms | 61 ms | Reopen median of 5: 60 ms (Chromium desktop), 128 ms (WebKit desktop), 64 ms (Chromium phone), 140 ms (WebKit phone). List rows 148–196 ms after the document. | **Closed**, holds |
| **G1** phone position | kept | kept | `phone-position.mjs`: Chromium 3,441 → 3,441 px, WebKit 1,237 → 1,237 px. Desktop (`scroll-unread.mjs`) Chromium 1,300 → 1,300 px. | **Closed**, holds |
| **G2** history beyond a page | 0.8 s per page | 830–850 ms | `history.mjs`, 116 rows: the older page loads by itself in 862 / 842 / 825 / 852 ms (Chromium desktop, WebKit desktop, Chromium phone, WebKit phone); the start "Today 05:02" is reached. | **Closed**, holds |
| **G3** presence after a send from another device | 1.5–4.9 s | 2.2–2.5 s | Working 2,146 / 2,123 / 2,178 / 2,450 ms after `session send`. | **Closed** against 2.7 s, holds |

### Earlier findings: then and now

| # | 0.3.55 | 0.3.57 | Verdict |
|---|---|---|---|
| **N1** dormant row says "No messages yet" | closed | Every dormant row keeps its last reply and time at 0.5 s and 8 s, all four. | **Closed**, holds |
| **N2** a send seconds after "Let it sleep" | bubble after 1.2–5.0 s | Sent at once after the sleep: the bubble at **22 ms** (Chromium desktop), **28 ms** (WebKit desktop), **42 ms** (Chromium phone), **53 ms** (WebKit phone). It waits as "Sending…", acknowledged after 1.6–2.0 s while the assistant wakes, then delivered once; Chromium shows "Sent — waiting for conversation…" for about 100 ms between. | **Closed** (T2) |
| **N3** two connection indicators | closed | One mark each: the desktop title, the phone list's pill. | **Closed**, holds |
| **N4** Details live offline | closed | See C2. | **Closed**, holds |
| **N5** "Load earlier activity" at the start | closed | Gone at the start of 116 rows. It is shown in an empty chat, see N16. | **Closed**, with N16 |
| **N6** empty chats and palette names | palette closed; wording not measured | A new empty assistant: the row says "Ready when you are"; the conversation shows a "Load earlier activity" button above "No timeline activity." ([desktop](assets/2026-12-12-im-audit/remeasure3-empty-chat.png)). Palette not re-read. | **Open** as N16 |
| **N7** phone: reply read while open is unread | probe error | `scroll-unread.mjs`, phones: `unreadBefore: null` in Chromium and WebKit. | **Closed**, holds |
| **N8** pill counts loaded history | open | At the start of Bun the pill reads "Back to latest ↓" with no count, all four. | **Closed** (T3) |
| **N9** divider missing | open | See B2. | **Closed** (T1) |
| **N10** Details says the state twice offline | open | One "Last known" line; the status log has no second word; the account dot is grey, not red. | **Closed** (T3) |
| **N11** phone list keeps the last chat tinted | open | No tint after Back, Chromium and WebKit phones. | **Closed** (T3) |

### New features

- **Mark all read and two devices** (`markread.mjs`, a desktop and a phone of one engine, an app badge recorded in place of the Badging API):

  | Step | Chromium: this device / other device | WebKit: this / other |
  |---|---|---|
  | Two replies from the command line: rows, "(2)" and badge 2 | 9.7 s / 9.7 s after the send | 9.6 s / 9.6 s |
  | Desktop: right-click the list, Mark all as read | 227 / 765 ms | 287 / 791 ms |
  | Phone: long press, Mark as unread | 109 / 754 ms | 73 / 562 ms |
  | Phone: Edit, Read all | 88 / 682 ms | 68 / 557 ms |

  Rows, title and badge change together in every step; the change log has no step back to an old state ([phone Edit](assets/2026-12-12-im-audit/remeasure3-phone-read-all.png)). The long-press menu starts with "Mark as unread". **Meets the bar.** The desktop has no visible control for it (N14).
- **Background-work line** (`bgline.mjs`, a 40-second `sleep` started in the background): "1 running in the background" shows 9.4 s (Chromium desktop) and 8.9 s (WebKit phone) after the send, once the command runs, and stays after the turn ends (15 s); it opens to "Sleep 40 seconds then print a marker · Command · 0 min · Running" and goes 49 s after the send, when the command ends. One line, no second marker; header, row and Details say Working only while the turn runs ([desktop](assets/2026-12-12-im-audit/remeasure3-desktop-background-line.png), [phone](assets/2026-12-12-im-audit/remeasure3-phone-background-line.png)). When the command ends, Claude answers on its own ("The background command finished"), and the chat turns unread. **Meets the bar.**
- **Recovery after a Controller kill** (`recover.mjs`, killed while a story streams; the page is never reloaded):

  | | Chromium desktop | WebKit phone |
  |---|---|---|
  | Page during the outage | "Connecting…", the composer stays usable | "Reconnecting…", then "Connecting…"; composer disabled for 1.8 s at the end |
  | Live again after `up` returned (`up` took 2.8 s) | 1.3 s | 2.3 s |
  | Turn 2: bubble / reply | 49 ms / **22.5 s** | 107 ms / **16.5 s** |
  | Turn 2 delivered once, no "Not sent" | yes | yes |

  The page comes back by itself and turn 2 goes through: **closed for this case**. Three things fall below the bar (N15): for about 1.7 s the header and Details say "Dormant" (with "Prepare now") while the conversation still shows "Puff is writing a reply · working 23s" and a Stop button ([desktop](assets/2026-12-12-im-audit/remeasure3-recover-dormant-and-writing.png)); turn 2 waits 9–10 s as "Sent — waiting for conversation…" behind the assistant's own restart turn, so its reply takes 16–23 s against 6–8 s; and the conversation shows "Controller restarted at 2026-12-13T21:31:33Z · work ended" with a raw UTC timestamp ([desktop](assets/2026-12-12-im-audit/remeasure3-recover-turn2.png)). The interrupted reply itself was complete after the restart.

### New findings

| # | Finding | Evidence | Severity |
|---|---|---|---|
| N12 | **An own send from a chat opened at its divider does not go to the latest.** The view stays where it opened, the own bubble is below the fold, and the pill counts it: "Back to latest ↓ 1". IM apps show the sender's message at the bottom. | `send-from-divider.mjs`: Chromium desktop opened 66 px up, 196 px up after the send, pill "↓ 1" ([desktop](assets/2026-12-12-im-audit/remeasure3-own-send-stays-up.png)); WebKit phone 555 → 652 px, pill without a count. Seen first in `bgline.mjs` ("↓ 2"). | annoys |
| N13 | **The header says "Dormant" for 2–3 s on each open of a sleeping assistant**, then "Online". The open itself wakes it, so the word changes under the reader every time. | `bgline.mjs` logs, Chromium desktop 1.7 s, WebKit phone 2.3 and 3.3 s; `recover.mjs` after a restart | annoys: a state that flips at once; owner decision whether W16 should stand |
| N14 | **Mark all read has no visible control on the desktop**: only a right-click on the list's blank space or the Other sessions line. The phone has Edit > Read all. | `markread.mjs`, BotWorkspace's `listMenu` | polish |
| N15 | **Recovery after a Controller restart**: "Dormant" header with a live "writing a reply" row and Stop button; the person's next message waits behind the assistant's restart turn (9–10 s of "Sent — waiting for conversation…"); a raw UTC timestamp in the "Controller restarted" row. | `recover.mjs`, both rows of the table above | annoys |
| N16 | **An empty chat shows "Load earlier activity" and "No timeline activity."** while its row says "Ready when you are". Nothing is earlier, and "timeline activity" is not IM wording. | New assistant Sprout, Chromium desktop, 3 s after creation | polish: leftover UI |
| N17 | **The unread dot comes 0.4–0.5 s before the row's sentence changes**: for that moment the row reads "Working on it" with a dot. | `scroll-unread.mjs` timelines: Chromium desktop 7,554 → 7,975 ms, WebKit phone 7,555 → 8,084 ms; not seen on the other two | polish |

**Probe notes, not product gaps.** On WebKit desktop `scroll-unread.mjs` stops at its arrival step: WebKit renders no new off-screen rows while the reader is scrolled up. `arrival-up.mjs` shows the pill going "↓ 1" then "↓ 2" and the reply on screen at once after a tap, so the reader sees nothing wrong. `send-flash.mjs` (Chromium phone) shows the own bubble re-laid out for one frame (y 675 → 606 → 645 px) when the delivered row replaces the sending copy; one frame, not visible.

**Unchanged and still meeting the bar.** Warm switches 20–102 ms in one frame each (`switch.mjs`); sending online: bubble 26–45 ms, "Sending…" clears in about 240 ms, working in the conversation 242–355 ms; an arrival while scrolled up on desktop holds the view and shows "Back to latest ↓ 2" (Chromium).

### Next round: slices with disjoint files

| Slice | Gaps | Owns | Test layer |
|---|---|---|---|
| U1: an own send goes to the latest | N12 | `ConversationTimeline`'s scroll on an own send (from any position, the divider included) and its arrived count (own entries never count). | Unit for the count; component fixture opened at a divider, send, at the latest with no pill. E47 extended on the WebKit phone. |
| U2: after a restart | N15, N13 | The client's working state of a turn the restart ended (cleared when the Host registers again), the header's presence words while an open wakes the assistant, the "Controller restarted" row's local time. Whether the person's message should wait behind the assistant's restart turn is the owner's decision. | Unit vectors for the ended turn and the header; E54 extended with the timings of `recover.mjs`. |
| U3: list and empty chat polish | N14, N16, N17 | A visible Mark all read on the desktop list, the empty chat (no "Load earlier activity", IM wording), the row's dot and sentence from one update. | Component fixtures (desktop list, empty chat); a unit vector for the row. |

- A1 still needs the real iPhone table.
- N13 and U2's message order need the owner's decision before a slice starts.

### Obvious one-line fixes

None made (the brief says fix nothing). The raw timestamp of N15 and the "No timeline activity." wording of N16 may each be one line, but they are left to U2 and U3.
