# History backfill: every chat's history in the journal
Status: built 2026-12-12; the cost numbers below were measured before the build and corrected after it. Follows `message-search.md` ("What the
index covers"): search must reach every chat the person can open, as IM apps do. It also answers the owner's question B: a session whose
history is in the journal opens from the journal, without its Controller reading native history first.

Modules (planned): `packages/agent-controller/src/publisher/history-backfill.ts` (the scheduler), `journal-publication.ts` (a backfill
pass reuses `answerOlder`'s prepend path), `agent-remote-protocol/src/remote-host-journal.ts` (detail-less items, backfill progress),
`agent-relay-core/src/host-journals.ts` (the backfill budget, progress), `agent-remote-protocol/src/message-search.ts` (the reach of a
search), the palette's status line.

| Clauses | Gaps when written | Closed by a test | Not tested, with the reason |
|---:|---:|---:|---:|
| 14 | 14 | 14 | 0 |

## Cost, measured on the owner's sessions (this Mac, 2026-12-12)
1,314 native sessions (947 Claude Code, 367 Codex), April to December 2026, 246,369 items. Sizes in UTF-8, per session:

| What | Total | Median | p90 | p99 | Largest |
|---|---:|---:|---:|---:|---:|
| Native files | 6,019 MiB | 259 KiB | 1.3 MiB | 24.8 MiB | 3,409 MiB |
| Journal with every body (text, tool input and output, reasoning, 300 B an item) | 2,495 MiB | 6 KiB | 305 KiB | 10.7 MiB | 1,547 MiB |
| of which tool input and output | 2,394 MiB (96 %) | 0 | 202 KiB | 10.6 MiB | 1,521 MiB |
| Journal with message bodies only, tool calls as detail-less items (estimated before the build, 300 B an item; see below) | 100 MiB | 5 KiB | 94 KiB | 0.8 MiB | 26 MiB |
| Text the index takes (the person's and the agents' prose) | 29.5 MiB | 3 KiB | 37 KiB | 0.2 MiB | 3.3 MiB |

Measured once built (`readNativeTimeline` of the Claude Code adapter over all 945 of this Mac's Claude Code sessions under 200 MB, each
item as the backfill publishes it, row and digest):

| Item | Items | Kept, an item | Whole, an item |
|---|---:|---:|---:|
| Tool call without its detail | 18,630 | 687 B | 3,317 B |
| Agent's message | 6,684 | 715 B | 715 B |
| Person's message | 4,387 | 1,275 B | 1,275 B |
| Reasoning without its text | 814 | 393 B | 534 B |
| All | 30,515 | 770 B | 2,379 B |

The 300 B an item first estimated was low: a tool call without its detail is about 690 B, as its row carries the item key, source key,
turn, time, digest and the cut command or path. Kept per session: median 5 KiB, p90 51 KiB, p99 0.4 MiB, largest 1.1 MiB; all of
them 22.4 MiB, against 69.2 MiB whole. The adapter reads what a resumed session shows (Claude Code's current conversation, so rows
before a compaction or on an abandoned branch are not read), which is why it finds about 30,000 items where the raw files hold more
blocks. Codex was not measured this way: reading its 367 threads goes through the app-server, and its text-only figures above stand.

What follows from it:
- With every body, one Host's backfill is 2.4 GiB: over the journal's 1 GiB per Host (journal C14), and 12 sessions are over the
  Cloudflare partition's 12 MiB per session. Tool output is 96 % of it and nobody searches by it.
- With tool calls as detail-less items the whole history of this Mac is about 57 MiB, recomputed with the measured sizes: Claude Code
  22.4 MiB measured; Codex about 34.5 MiB from its counts (13,518 tool calls at 687 B, 22,859 reasoning items at 393 B, 8,504
  messages with 14.2 MiB of text and about 350 B of row each; an upper bound, as Codex's messages include the instructions it is
  given). 99 % of Claude Code sessions are under 0.4 MiB. The first estimate, 100 MiB, counted every content block of the raw files
  as an item.
- The text index of eight months of this Mac is 29.5 MiB, near the 32 MiB a Host has today (message-search C13).

## Rules
- C1. **What is published.** A backfill publishes a session's native history older than its journal's oldest item, as `prepend`s, in
  the order and with the item keys and digests a reader would publish. Messages (`user_message`, `assistant_message`) carry their body.
  Tool calls, their output and reasoning are published **detail-less**: key, digest, kind, title and status, no body; a page that shows
  one asks its body through the existing fill (`journal_fill_request`) while the Controller is online, and shows "Details are on the
  computer" otherwise. The protocol adds detail-less complete items to `CompleteItemInput`; the fixture and compatibility metadata follow.
- C2. **Which sessions, in which order.** Every native session a Provider of the Host lists, newest activity first, so the oldest
  sessions come last; within a session, newest history first, page by page (at most `JOURNAL_OLDER_MAX_LIMIT` = 200 items a page).
- C3. **When.** Only while the Host is idle: no turn running in any of its sessions, and none for 30 s. A turn that starts pauses the
  backfill before its next page; the page in flight finishes.
- C4. **Throttle.** One session at a time; at most one page every 2 s and 4 MiB a minute; native history is read with the Provider's
  history reader, never by starting the agent's process. To verify before the build: Claude Code's reader parses its files; whether
  Codex can list and read a session without its app-server running is an assumption check (`pnpm test:native:codex`).
- C5. **Resumable.** The journal is the record of progress: a session's journal knows its oldest item and whether older history remains
  (`olderAvailable`). A Controller that restarts asks the Relay where each session stands and goes on from there; a small ledger in the
  Controller's state directory only remembers which sessions are finished, so it does not re-read them.
- C6. **A session that changed** (a native file rewritten, a fork, a handoff) is backfilled from where its journal stands; a replaced
  journal (journal C9) starts the session's backfill again.

## Limits
- C7. **Per session:** a backfill stops at 8 MiB of journal for the session (the Cloudflare partition allows 12 MiB; 4 MiB stays for
  live work). Measured: 99 % of sessions need under 1 MiB this way.
- C8. **Per Host:** backfilled history counts against a backfill budget of 256 MiB of the Host's 1 GiB journal budget, so live and
  opened sessions keep 768 MiB. Reason: this Mac's eight months of history is about 57 MiB, so 256 MiB is about three years at today's rate; when it is
  full the oldest sessions stay out, and the page says how far search reaches (C11).
- C9. **The index:** text only, as today (message-search C7, C8). Its budget per Host rises from 32 to 64 MiB: eight months of this
  Mac's text is 29.5 MiB plus keys, so 32 MiB would start dropping the oldest messages within weeks. An account's bound is the sum over
  its Hosts, as for the journal.
- C10. **The Relay** refuses a backfill page over the backfill budget with `quota_exceeded`, as for any prepend (journal C20): the
  journal stays whole and served, and the Controller stops backfilling that Host until room is made.

## What the page says
- C11. **Reach.** While a backfill runs, or after it stopped for the budget, a search answer carries `reach`: the time back to which
  every chat of every Host searched is indexed whole (the oldest such time over the Hosts). The palette's status line says
  "已搜索到 12 月 3 日" ("Searched back to 3 Dec") under the results; with no `reach` the search is complete and says nothing.
- C12. **Opening from the journal (question B).** A session whose history the journal holds opens from it, as a journal-served session
  does today: its rows show without the Controller reading native history; older pages come from the journal while it has them.

## Guarantees
- C13. A backfill never changes a session's live order: it only prepends, and a live row that arrives meanwhile is published as it
  would be without a backfill (the publisher's lane serializes them, as `answerOlder` does).
- C14. Nothing a backfill publishes reaches the index except message text, with credentials replaced (message-search C7, C8).

## Tests

| Clause | Test(s) that prove it |
|---|---|
| C1 | protocol `item-detail.test.ts` (fixture `item-detail.v1.json`, every kind); Controller `journal-publisher.test.ts` > "backfills older history before the journal's oldest item: messages whole, a step without its detail, marked backfill" (and a fill restores it whole with the same digest); journal `journal-detail.test.ts`; Relay `journal-session-detail.test.ts` (detail request online and with the Controller away); client and timeline row tests (loading, on the computer, filled); E47 (a step opened reads its output from the computer) |
| C2 | `history-backfill.test.ts` > "waits for the Host to be idle 30 s, then backfills the most recently active session first and the oldest last" |
| C3 | `history-backfill.test.ts` > "pauses while a turn runs and starts again only after 30 s of quiet" |
| C4 | `history-backfill.test.ts` > "takes a step every 2 s at most, and no more than 4 MiB a minute"; provider tests: Claude `history-timeline.test.ts` (no query port, catalog only), Codex `native-timeline.test.ts` (only initialize, thread/read, thread/turns/list) and the Codex native check (no resume, no turn) |
| C5 | `history-backfill.test.ts` > "goes on from the ledger after a restart", "the backfill ledger in a file"; the acknowledgement's `oldestItemKey` (Relay and Cloudflare tests, uplink transcripts) |
| C6 | `history-backfill.test.ts` > "steps a session a runtime already publishes through that publication, and opens none", "moves on from a session whose journal does not go live" |
| C7, C8, C10 | Relay `host-journals-backfill.test.ts` (8 MiB a session, 256 MiB a Host, refusal leaves the journal whole); Controller "stops a session's backfill when the Relay refuses it for its budget" |
| C9 | message-search.md C13 (64 MiB per Host) |
| C11 | Relay search-routes reach tests; `history-backfill.test.ts` > "reports how far it reached"; palette reach tests (en, zh, other year); E47 (no reach once done) |
| C12 | Relay: a session bound from its journal head opens at once; E47 (the session never opened shows its first rows in about 0.1 s, its runtime started only after) |
| C13 | journal-publisher tests (prepends in the lane, live rows unchanged) |
| C14 | message-search C7, C8 (the index takes message text only) |

## Measured end to end (E47, this Mac, 2026-12-12)
A session of 600 rows nobody opened, with a command among its oldest rows:

| Browser | Searchable after the Controller connected (idle wait 500 ms) | Opened from the journal: first rows | At the match | 
|---|---:|---:|---:|
| Chromium | 661 ms | 94 ms | 516 ms |
| WebKit | 1,832 ms | 123 ms | 751 ms |
