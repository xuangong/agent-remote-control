# Chats roster and the conversation column
Module: roster `agent-remote-lab/src/features/chats/BotRoster.tsx` (rows on `ui/ListRow`), header `AssistantTopBar.tsx`; the column `agent-client-web/src/react/` (`ConversationPins`, `ActivityRun`, `activity-runs.ts`, `AgentTimeline`, `items/AnswerLines`, `items/TaskInputItem`, `useTimelineScroll`) and `agent-remote-lab/src/conversation/ConversationTimeline.tsx`; kit parts `primitives/PinnedBanner`, `Disclosure` (`ActivityGroup`), `EmptyState`. Audit: `docs/superpowers/reviews/2026-11-30-ui-design-audit.md` (phase 1).

| Clauses | Gaps when written | Closed by a test | Not tested, with the reason |
|---:|---:|---:|---:|
| 14 | 0 | 14 | 0 |

## Purpose
- V1. A roster row is the avatar and two lines of one height (64 px). Line one is the name, a star after it for the primary assistant, and the time at its end; line two is the sentence, led by the role, label, chief mark or a directory mark as quiet text. A name is cut only by its own length, never by a tag, at 390, 768 and 1440 px; a row with no message says so ("No messages yet"), so the list never jumps. An empty roster offers "Start an assistant"; the touch welcome names no keyboard shortcut. (Tests: `BotRoster.test.tsx`, `roster-rows.spec.ts`.)
- V2. The conversation header is a flat 56 px bar with a hairline. Its second line is the bot's presence ("Online", "Dormant", "Working", "Needs you", "Offline", see V14), never the text of a message. (Tests: `BotWorkspace.test.tsx`, `chats-conversation` baselines.)
- V3. The goal and the team page are banners in the column's flow, between the header and the scrolling timeline, so no message is drawn under them at any scroll position. Each is one 40 px row (44 on a touch screen) of one height in every state; its summary gives way first in a narrow column. The opened page is a panel bounded to under half the window and scrolling inside it, a full-height sheet with one header on a phone, and it leaves out a first heading that only repeats its title. Opening it or a rewrite moves no entry of the timeline. (Tests: `ConversationPins.test.tsx`, `conversation-polish.spec.ts`, `team-page-pinned.spec.ts`, `session-goal-pinned.spec.ts`, `design-kit.spec.ts`.)
- V4. The conversation shows messages, approvals, questions and failures. Bookkeeping events (standing instructions, routines that ran or are due, item and chief changes, other assistants' messages) fold into one Activity line per run of consecutive events ("3 background events"), on the left edge of the bubbles; a lone event keeps its own line. A turn that said nothing joins the run; a turn with an answer, a failed step, an answered request, a letter or a card does not, and a turn holding a search or Trace target stays on screen. Open, the run shows each event plainly as its own entry. (Tests: `activity-runs.test.ts`, `AgentTimeline.activity.test.tsx`, `TaskInputItem.test.tsx`, `conversation-polish.spec.ts`.)
- V5. An answer a bot gave to what the person asked it is a bubble with the bot's avatar, who answered, and the question quoted; one still being answered is a quiet line. (Tests: `AgentTimeline.answers.test.tsx`, `mention-answer.spec.ts`, `conversation-polish.spec.ts`.)
- V6. "Back to latest" is a centred pill 8 px above the composer that adds no height to the timeline, with the count of entries that arrived while the reader was away; it is gone at the latest message. (Tests: `conversation-polish.spec.ts`, `workbench.spec.ts`.)
- V7. The send button is the brand accent when there is something to send and quiet when there is not; it is the only accent in the composer. (Test: `conversation-polish.spec.ts`.)

## Guarantees
- V8. Message text sets in the body size of the type scale. On a phone a bubble takes the width its row leaves beside the avatar, lists indent 20 px per level, and the line height is 1.5 (1.65 in Chinese). (Tests: `chats-conversation` and `chats-activity` baselines, desktop and phone, light and dark, English and Chinese.)
- V9. A reading position is a line of text, not an offset: when only the foot of a message shows under the top, the position is kept against the next message, and the character the reader was on stays on its line after a reload with another type size and after the window narrows. It never reads a row of a turn the browser has not rendered. (Tests: `chat-scroll-memory.spec.ts` on Chromium and WebKit, desktop and phone; `useTimelineScroll.test.tsx`, `timeline-entry-index.test.ts`.)
- V13. A conversation opens from this device's saved copy at once, and while the Relay has not confirmed that copy the header's second line says "Syncing…" in place of the assistant's state, which is the copy's and may be old; the line ends the moment the connection's first page confirms the rows (or a replacement epoch is read). While the device has no network the line says "Offline, showing saved history" and does not claim to sync, and it changes to "Syncing…" when the network answers. In that window a request taken from the copy is shown but not answerable ("Checking that this is still waiting for you…"), the composer stays usable and a message typed is sent normally, because the Relay orders it. The newer turns arrive without moving the reading position: a reader at the end follows the new end, a reader further back keeps the same row at the same height and gets the "Back to latest" pill. Behind means exactly `timeline.restoredFromDevice` or a pending replacement epoch (`conversationSync`); no row of the Chats list is marked, since its sentence and time come from the Relay's shared states, not from the copy. (Tests: `conversation-sync.test.ts`, `AssistantTopBar.test.tsx`, `SessionWorkbench.sync.test.tsx`, `InteractionPanel.test.tsx`, `AgentTimeline.turns.test.tsx`, `conversation-sync.spec.ts` on Chromium and WebKit, desktop and phone.)

- V14. A bot's presence is drawn once per surface from one rule (`presenceView` over `botPresence`, the shared `derivePresence`): the dot on the avatar of its roster row and of the header, and the header's second line, which says the same word (with the Resting mark after it; the offline reason is the line's tooltip). While the conversation is behind the Relay the sync words (Syncing, Preparing, Computer offline) take the line, as in V13, and the dot stays. A row that needs the owner shows the raised hand on its avatar in place of the old ringed dot (`data-needs-you` stays); the unread dot is another signal and stays; the Resting tag stays beside the name as the pause mark, so a row never carries two marks for one need. A bot whose Controller has not said whether its runtime is resident has no dot and keeps the older words. (Tests: `BotRoster.test.tsx`, `AssistantTopBar.test.tsx`, `presence.spec.ts`.)

## Errors and refusals
- V10. A failed goal action stays visible in a narrow column, where the rest of the summary is dropped. (Tests: `ConversationPins.test.tsx`, `session-goal-pinned.spec.ts`.)
- V11. A conversation whose first page arrived and that holds nothing shows the kit's EmptyState, centred in the column; before the first page it shows the skeleton, never this. (Tests: `AgentTimeline.unloaded.test.tsx`.)
- V12. The tab that hides the composer is not a loose chevron: it sits 4 px above the capsule in the dock's own padding (24 px), so it never touches the capsule's border or covers conversation text; with a mouse it shows while the pointer or focus is in the composer, on a touch screen while the composer has focus. A reply from a delegated bot carries that bot's avatar, not the conversation assistant's, and the session-subagents disclosure sits on the bubbles' left edge in the footnote style. (Tests: `conversation-polish.spec.ts`, `composer-capsule.spec.ts`, `AgentTimeline.answers.test.tsx`.)

| Clause | Test(s) that prove it |
|---|---|
| V1 | `BotRoster.test.tsx` (name line holds name, star, time; second line for every row; empty action), `roster-rows.spec.ts` (390, 768, 1440; Chromium and WebKit) |
| V2 | `BotWorkspace.test.tsx`; `visual-surfaces.spec.ts` `chats-conversation` |
| V3 | `ConversationPins.test.tsx`, `conversation-polish.spec.ts` (top, middle and foot; panel and sheet; long goal), `team-page-pinned.spec.ts`, `session-goal-pinned.spec.ts`, `design-kit.spec.ts` |
| V4 | `activity-runs.test.ts`, `AgentTimeline.activity.test.tsx`, `TaskInputItem.test.tsx`, `conversation-polish.spec.ts` |
| V5 | `AgentTimeline.answers.test.tsx`, `mention-answer.spec.ts` |
| V6 | `conversation-polish.spec.ts`, `workbench.spec.ts`, `mobile-viewport-reflow.spec.ts` |
| V7 | `conversation-polish.spec.ts` |
| V8 | `visual-surfaces.spec.ts` `chats-conversation`, `chats-activity`, `chats-roster` |
| V9 | `chat-scroll-memory.spec.ts` (a reload with another type size; a narrower window), `useTimelineScroll.test.tsx` |
| V10 | `ConversationPins.test.tsx`, `session-goal-pinned.spec.ts` |
| V11 | `AgentTimeline.unloaded.test.tsx` |
| V12 | `conversation-polish.spec.ts`, `composer-capsule.spec.ts`, `AgentTimeline.answers.test.tsx` |
| V14 | `BotRoster.test.tsx`, `AssistantTopBar.test.tsx`, `presence.spec.ts` |
| V13 | `conversation-sync.test.ts` (behind, caught up, offline), `AssistantTopBar.test.tsx` (header words), `SessionWorkbench.sync.test.tsx` (report and gate), `InteractionPanel.test.tsx`, `AgentTimeline.turns.test.tsx` (saved request unanswerable), `conversation-sync.spec.ts` (Chromium and WebKit; desktop and phone; English and Chinese) |

## Mutations the tests catch
| Clause | Mutation | Test that fails |
|---|---|---|
| V4 | events never folded (`activityBlocks` finds no event) | `activity-runs.test.ts`, `AgentTimeline.activity.test.tsx` |
| V9 | the top message kept by its pixel offset when only its foot shows (`FOOT_ONLY = 0`) | `chat-scroll-memory.spec.ts` rewrap and narrow tests on Chromium |
| V13 | `conversationSync` never reports behind (`behind = false`) | `conversation-sync.test.ts`, `SessionWorkbench.sync.test.tsx`, `conversation-sync.spec.ts` header, offline and request tests |
| V13 | a syncing conversation leaves its requests answerable (`waiting` ignores `syncing`) | `InteractionPanel.test.tsx`, `AgentTimeline.turns.test.tsx` |
