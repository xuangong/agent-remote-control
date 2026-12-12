# App shell: the installed app's start and its move to a new build

Module: `agent-remote-lab/src/app-shell/` — `app-shell.ts` and `service-worker.ts` (the worker: the stored shell and its caches),
`register.ts` (registration and the checks for a new build), `new-version.ts` (when an open page moves to a new build),
`useNewVersions.ts` (the running workbench's part: its writes in flight, its records, a Relay it cannot read) and `UpdateNotice.tsx`.
The writes in flight are counted by `kernel/workspace-access.ts`; the records are those every launch restores (`kernel/conversation-recovery.tsx`,
`kernel/recovery-writes.ts`, `kernel/opening-place.ts`). Design source: IM R7 (board item 83, 2026-12-12): "the Relay and the page
ship together" holds only if an open page actually updates.

| Clauses | Gaps when written | Closed by a test | Not tested, with the reason |
|---:|---:|---:|---:|
| 9 | 0 | 8 | 1 |

## How established apps take a new version, and the choice

Checked on 2026-12-12. Telegram Web A (`Ajaxy/telegram-tt`, open source) polls a version file and, when it is newer, shows an
"Update" button in the chat list; the person reloads. Telegram Web K (`morethanwords/tweb`) activates its new service worker at once
(`skipWaiting`) and the new build applies at the next load, followed by a changelog message. Slack and WhatsApp Web are closed source;
as observed, Slack reloads its client by itself when the person is away or idle and keeps their place, and falls back to an
"updated, reload" banner, while WhatsApp Web shows a "click to update" banner and forces an update screen when the server stops
accepting an old version. All of them keep two paths: a quiet one the person does not have to act on, and a forced one when the
server and the client no longer understand each other.

Choice: Slack's quiet path without a banner, because the Workbench already restores everything a person would lose (the
conversation, the reader's line, drafts, the layout) from the records every launch reads, and the owner wants native behavior with
no prompt and no jump. The forced path is WhatsApp's, without a screen in between: the page restarts as soon as a new build has
taken over and says so in one quiet line. A button (Telegram) was rejected: it asks the person to manage versions, and an open phone
app would still run an old page for hours.

## Inputs and outputs
- A1. The worker of a new build stores its whole shell and then takes over the open pages (`skipWaiting`, `controllerchange`); the
  page keeps loading its own build's bundles from that build's cache until it restarts. (Tests: `app-shell.test.ts`; E14.)
- A2. An open page asks for a new build when it comes back to the front (at most once a minute) and every ten minutes while it stays
  shown, never from the background; a demanded update asks at once. (Test: `register.test.ts`.)

## States and transitions
- A3. A page restarts onto a new build only after its worker has taken over, and only at a quiet moment: when the person leaves the
  page (no agent turn running in a conversation on screen, no write to the Relay unanswered, no open dialog), when they come back to
  it, or after five minutes without input while shown (the same, and no draft being typed in a focused field). A moment that is not quiet waits for the next one; it restarts once.
  (Tests: `new-version.test.ts`; E49 both moments, in Chromium and WebKit.)
- A4. Before the restart the page writes out its recovery records, and the restarted page shows the same conversation, the same
  message at the same offset (2 px), the same draft and the same Window layout, on the new build. A restart while hidden relies on the
  timeline taking no scroll of a hidden page for the reader's line (navigation-stack N3). (Tests: `new-version.test.ts`; E49; E13's
  hidden reload; `useTimelineScroll.test.tsx`.)
- A5. An open dialog, a menu or an alert counts as a choice in progress; a non-modal window that a launch restores (the Ask window,
  `data-restored-after-update`) does not. (Test: `new-version.test.ts`.)

## Errors and refusals
- A6. A Relay answer this page cannot read (one the public protocol rejects, or a protocol error naming another protocol version)
  demands the update: the page asks for the new build at once and restarts as soon as one has taken over, quiet or not, after the
  writes in flight are answered or three seconds have passed. No new build means no restart, so a bad frame alone never loops the
  page. (Tests: `new-version.test.ts`, `useNewVersions.test.tsx`.)
- A7. After a demanded update the page says in one line that it moved to the new version and the drafts are kept, for five seconds;
  a quiet update says nothing. (Tests: `useNewVersions.test.tsx`; E49 checks that a quiet one shows no line.)

## Limits
- A8. A write is a request to the Relay other than GET or HEAD, counted from the moment it is sent until its answer or its failure.
  (Test: `workspace-access.test.ts`.)

## Guarantees
- A9. No blank frame: the launch screen's mark appears only after 400 ms, and until then the page has drawn nothing that counts as
  content, so the browser keeps the page before on screen (paint holding) until the restarted page draws the conversation from the
  stored shell. Not tested here: neither engine's headless mode exposes the frame the compositor keeps. Confirm on the iPhone and on
  the desktop app that a restart shows no launch mark and no empty ground.

| Clause | Test(s) that prove it |
|---|---|
| A1 | `app-shell.test.ts`; E14 `e14-installed-app.e2e.ts` |
| A2 | `register.test.ts` (back to the front once a minute, shown every ten minutes, on request) |
| A3 | `new-version.test.ts` (quiet moments, idle wait, waits out a running turn, a dialog or a send, restarts once); E49 `e49-quiet-update.e2e.ts` |
| A4 | `new-version.test.ts` (records written before the reload); E49 (same URL, row offset, draft, layout, new build); E13 hidden reload; `useTimelineScroll.test.tsx` (no scroll of a hidden page is the reader's) |
| A5 | `new-version.test.ts` (`OPEN_DIALOGS`, the dialog fact) |
| A6 | `new-version.test.ts` (demand asks, then restarts while typing; waits for writes at most 3 s); `useNewVersions.test.tsx` |
| A7 | `useNewVersions.test.tsx` (the line and its end); E49 (no line after a quiet update) |
| A8 | `workspace-access.test.ts` (writes counted until answered or failed; reads not counted) |
| A9 | Not tested (see A9) |
