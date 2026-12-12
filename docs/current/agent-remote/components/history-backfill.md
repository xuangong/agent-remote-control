# Transcript watcher: every chat from now on in the journal
Status: built 2026-12-12. Follows `message-search.md` ("What the index covers"): search must reach every chat the person can open, and the
owner's question B: a session opens from its journal, without its Controller reading native history first.

The first design published every session's whole older history into its journal (a backfill). The owner dropped it: reading long
sessions again costs too much Host CPU and memory (a 1.5 GiB transcript on a 16 GB Mac). Instead the Controller watches transcripts and
appends what is written, and search says from when it covers every chat. History written before the watcher began is not read in bulk;
it reaches the journal only as it does without the watcher (a session opened, or older pages a reader scrolls to).

Modules: `packages/agent-controller/src/publisher/transcript-watcher.ts` (the watcher), `host-transcript-watcher.ts` (its wiring in the
Controller), `journal-publication.ts` (`opening: 'append'`), the providers' `followNativeTimeline` (`agent-provider-sdk/src/provider.ts`;
Claude Code and Codex), `agent-remote-protocol/src/item-detail.ts` (items without their detail) and `message-search.ts` (`reach`),
`agent-relay-core` (detail requests, reach), the palette's status line.

| Clauses | Gaps when written | Closed by a test | Not tested, with the reason |
|---:|---:|---:|---:|
| 12 | 12 | 12 | 0 |

## Why not a backfill
The cost of the dropped backfill, measured on the owner's sessions (this Mac, 2026-12-12), is kept for the record:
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
- W1. **Follow, never re-read.** For every native session of a provider that offers `followNativeTimeline`, the watcher keeps a cursor
  (a byte offset and the bounded state the provider needs) and reads only what was written after it: at most 4 MiB a call, again at once
  while more is left. Work and memory are proportional to the new bytes, not to the transcript.
- W2. **Where a session starts.** A session first seen starts at its transcript's current end: nothing before is read. A session created
  after the watcher began is read from its start, since all of it is new.
- W3. **Append, then save.** New complete items are appended whole to the session's journal by a publication that opens with them
  (`opening: 'append'`: one `append` and one `complete` an item, then the head; never a window, which would read as a changed history).
  The cursor is saved only once the Relay holds them, so a restart resumes at the first item it does not hold and nothing is appended twice.
- W4. **Live sessions.** A session a runtime publishes is not followed (its publication appends what it writes); its cursor moves to the
  transcript's end, so the watcher starts after it once the runtime is released.
- W5. **What cannot be followed.** A transcript rewritten or truncated, a branch switch or a compaction answers `reset`: the cursor moves to
  the end, and what changed reaches the journal when the session is next opened, whose window replaces it.
- W6. **Pace.** The watcher lists the sessions every 5 minutes and follows each known session every 30 s; a follow with nothing new only
  checks the transcript's size.
- W7. **Equality.** The items a follow gives equal what a reread of the resumed session gives for the same rows (item keys, source keys,
  turn ids, content), so a session opened later finds its journal unchanged (journal C7).

## Items without their detail
- W8. Tool calls and reasoning may be kept without their detail (`withoutDetail`: a tool call keeps its name, status and the cut command
  or path; reasoning keeps its place): the journal's routine eviction keeps them so instead of dropping the body, and messages keep their
  words. A page that opens such a step asks for its detail (`timeline_detail_request`), which the Relay fills from the computer while it is
  online; offline the page says "Details are on the computer" (详情在电脑上). The same rule names steps in a bot's content reads.

## What the page says
- W9. **Reach.** The Controller reports the time its watcher first began (kept in its ledger across restarts) with `journal_backfill`;
  a search answer carries it as `reach`, and the palette says "Searched back to 3 Dec" (已搜索到12月3日) under the results: every message
  written since then is searched; older ones only where a journal already holds them.
- W10. **Opening from the journal (question B).** A session whose journal has a head opens from it at once, also one the Relay never bound
  (it binds it from the head); the Controller attaches in the background.

## Limits
- W11. The text index keeps 64 MiB per Host (message-search C13); the journal keeps its own limits (journal C13 to C16). The watcher's
  ledger holds one bounded cursor per session.
- W12. Nothing the watcher appends reaches the index except message text, with credentials replaced (message-search C7, C8).

## Tests
| Clause | Test(s) that prove it |
|---|---|
| W1, W2 | `transcript-watcher.test.ts` > "starts an old session at its current end, so old history is never read ...", "reads a session created after it began from its start, in calls of bounded size"; the providers' follow tests (no read before the cursor) |
| W3 | `transcript-watcher.test.ts` > "resumes after a restart at the cursor it saved, and appends nothing twice", "keeps its cursor when an append fails ..."; `journal-publisher.test.ts` > "opens with the items a transcript watcher read appended whole, item by item, with no window, then the head" |
| W4 | `transcript-watcher.test.ts` > "does not follow a session a runtime publishes, and starts after what the runtime wrote once it is released" |
| W5 | `transcript-watcher.test.ts` > "moves to the end of a transcript that cannot be followed ..."; the providers' reset tests |
| W6 | `TRANSCRIPT_WATCHER_LIMITS`; E47 with a 200 ms poll |
| W7 | the providers' follow-equals-reread tests |
| W8 | protocol `item-detail.test.ts`; journal `journal-detail.test.ts`; Relay `journal-session-detail.test.ts`; client and timeline row tests; E-flows E46 |
| W9 | `transcript-watcher.test.ts` > "reports the time it first began as the reach, the same after a restart"; Relay search reach tests; palette reach tests; E47 |
| W10 | Relay `broker-journal-attach.test.ts`; E47 |
| W11, W12 | message-search tests |

## Measured end to end (E47, this Mac, 2026-12-12)
A session with 600 old rows nobody opened; a terminal writes two rows to it. Old history is not found; the new rows are:

| Browser | Written word searchable (poll 200 ms) | Opened from the journal: first rows | At the match |
|---|---:|---:|---:|
| Chromium | 213 ms | 84 ms | 144 ms |
