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
- W2. **Where a session starts, and what coverage claims.** Coverage claims only what is in the journal. The watcher's first pass
  records where every listed session starts (its transcript's end, saved as its cursor) and only then claims coverage, from that moment;
  a crash on the way claims nothing and the next start records again. A session created after coverage began is read from its start.
  An older session first seen later (listed late) has its start recorded first; when it was written to after coverage began, what was
  written before its start is not in its journal, so coverage moves to that moment rather than claim it.
- W3. **Append, then save, safely.** New complete items extend the session's journal by a publication that opens with them
  (`opening: 'append'`: one `extend` of complete items with their digests, then the head; never a window, which would read as a changed
  history). `extend` is idempotent by item: an item the journal already holds is left as it is. The cursor is saved only once the Relay
  holds the items, atomically (a temporary file, synced, renamed over the old one, the directory synced), with its digest, after the
  cursor before it is kept as the session's previous cursor. A crash at any point therefore leaves a whole cursor: the new one, or the
  previous one, whose items the extend takes again without adding them twice. A cursor file that is empty, cut short or does not match
  its digest is not used: the previous cursor is; when neither can be read the session is read again from its transcript's start (never
  from its end), which the extend makes safe. E51 kills the watcher 200 times while it extends and saves: no line is lost, none is added
  twice, and no cursor file is left damaged (with cursors written in place instead, the same run leaves damaged files and fails).
  Temporary files a killed write left are removed when the ledger is opened again.
- W4. **Live sessions.** A session a runtime publishes is not followed (its publication appends what it writes); its cursor moves to the
  transcript's end, so the watcher starts after it once the runtime is released.
- W13. **An append describes the session, not itself.** The head an append publishes is what the session's pages read until a runtime
  publishes again, so it says what the session is, not what the append can do: it takes messages (a page's message opens its runtime,
  `host-warm-set.md` W14) unless its provider's sessions are read-only, and its runtime is not unavailable, as the append's source keeps
  its stream open until the append is released. An append often lands just after a bot was let sleep (what it wrote since the last pass,
  W4): a head that said "takes no messages" or "agent unavailable" refused or stranded the owner's next message while the header said
  Online (audit N2). E52 sends at the moment of the release, ten times in each engine.
- W5. **What cannot be followed.** A transcript rewritten or truncated, a branch switch or a compaction answers `reset`: the cursor moves to
  the end, and what changed reaches the journal when the session is next opened, whose window replaces it.
- W6. **Pace.** The watcher lists the sessions every 10 minutes (a Claude Code listing reads every transcript's head: about 0.8 s of CPU and
  a 465 MB worker for this Mac's 958 sessions, too much every 30 s). Every 30 s it follows the sessions active within the last day, and
  those whose listed update time moved; a session dormant longer is seen at the next listing. A follow with nothing new only checks the
  transcript's size (Claude Code) or asks for the thread's newest turn (Codex).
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
- W11. The text index keeps 64 MiB per Host (message-search C13); the journal keeps its own limits (journal C13 to C16). The watcher holds
  no cursor in memory between passes: each session's cursor (at most about 25 KiB) is a file of its own in the Controller's state
  (`transcript-watcher/`), read when the session is followed and written when it moves. A pass follows one session at a time, so its
  memory is one follow call: at most 4 MiB of transcript and its observations.
  Measured (`transcript-follow-memory.local.test.ts`, 50 synthetic transcripts growing 2 MB each a round to 10 MB, followed in turn):
  following them holds 3.3 MiB more than the same run without follows, about 67 KiB a session, all of it the cursors this test keeps in
  memory (the Controller keeps them on disk instead); one follow call of 2 MB allocates at most 8.2 MiB. The 214 MiB of the earlier
  growing-transcript run is that whole test process (Node, the test runner and the synthetic file's writer), not what a follow holds.
- W12. Nothing the watcher appends reaches the index except message text, with credentials replaced (message-search C7, C8).

## Tests
| Clause | Test(s) that prove it |
|---|---|
| W1, W2 | `transcript-watcher.test.ts` > "starts an old session at its current end, so old history is never read ...", "reads a session created after it began from its start, in calls of bounded size", "coverage" > "claims nothing until every session's start is recorded ...", "records where an older session first seen late starts ..."; the providers' follow tests (no read before the cursor) |
| W3 | `transcript-watcher.test.ts` > "resumes after a restart at the cursor it saved, and appends nothing twice", "keeps its cursor when an append fails ...", "the watcher ledger" (digest, previous cursor, lost), "a lost cursor" (read again from the start); journal `journal-extend.test.ts` (extend is idempotent by item); `host-transcript-watcher.test.ts` (atomic writes, temporary files removed when the ledger opens); `journal-publisher.test.ts` > "opens with the items a transcript watcher read as one extend, with no window, then the head"; E51 `e51-watcher-crash.e2e.ts` (200 kills) |
| W4 | `transcript-watcher.test.ts` > "does not follow a session a runtime publishes, and starts after what the runtime wrote once it is released" |
| W13 | `host-transcript-watcher.test.ts` > "the head an append publishes" (takes messages and is not unavailable; a read-only provider's takes none); E52 `e52-send-at-release.e2e.ts` (Chromium and WebKit) |
| W5 | `transcript-watcher.test.ts` > "moves to the end of a transcript that cannot be followed ..."; the providers' reset tests |
| W6 | `TRANSCRIPT_WATCHER_LIMITS`; E50 with a 200 ms poll |
| W7 | the providers' follow-equals-reread tests |
| W8 | protocol `item-detail.test.ts`; journal `journal-detail.test.ts`; Relay `journal-session-detail.test.ts`; client and timeline row tests; E-flows E48 |
| W9 | `transcript-watcher.test.ts` > "reports the time it first began as the reach, the same after a restart"; Relay search reach tests; palette reach tests; E50 |
| W10 | Relay `broker-journal-attach.test.ts`; E50 |
| W11, W12 | message-search tests |

## Measured end to end (E50, this Mac, 2026-12-12)
A session with 600 old rows nobody opened; a terminal writes two rows to it. Old history is not found; the new rows are:

| Browser | Written word searchable (listing and poll every 200 ms) | Opened from the journal: first rows | At the match |
|---|---:|---:|---:|
| Chromium | 214 ms | 97 ms | 162 ms |
| WebKit | 108 ms | 108 ms | 194 ms |

## Following a growing transcript (provider side, measured 2026-12-12)
`followNativeTimeline` (SDK `AgentNativeTimelineFollow`) is how an adapter hands the Controller's watcher what a native session wrote since
the last call. Old history is never read again.

**Claude Code** (`packages/agent-provider-claude/src/transcript-follow.ts`). The cursor is opaque base64url JSON: the byte offset after the last
complete line given, a digest of the 256 bytes before it, and the state a reread would have built for the recent rows: the newest 64 user and
assistant entries and the newest 32 other entries (uuid, parent, kind, message id, turn, line offset, whether given; entries dropped from
the middle are linked past), the block counts of the newest 32 messages and the newest 64 tool calls started. A cursor is at most about 25 KB
(24.5 KB measured after 560 MB), however long the transcript is. A call reads the 256 bytes before the offset together with at most `maxBytes`
(default 4 MiB) after it, takes only the complete lines, and projects the new rows with the state the cursor carries; a half-written last line
waits. The leaf, chain and message-sibling rule of the reread is applied to the recent entries and the new rows: a row joins the conversation as
the reread would put it, and anything else answers `reset` with no observations and a cursor at the current end: a truncated or rewritten file
(digest), a branch switch or a row hanging from an entry the cursor no longer holds, a compaction boundary, an input folded behind a later
message, a repeated uuid. A cursor made at the end of a transcript carries no state, so rows are skipped until the first prompt after it (nothing
in a turn that began before the cursor can be given whole); `fromStart` has the whole state from the first byte.
Equality with the reread (SDK session read, transcript extras, turn ids, projection): the unit tests feed synthetic transcripts (parallel tools,
messages of several rows, folded input, a result in a later call than its tool) in chunks of many sizes and compare; two real transcripts of this Mac
(7.0 MB and 3.7 MB) followed in uneven chunks give exactly the reread's items; a third (17 MB) answers reset three times (twice because a newer branch end replaced a row already given, once because the recent entries held no
main-thread branch end), and all 1,154 items it gave are items the reread holds, identical.

A synthetic transcript of 563 MB (tool outputs of 40 to 760 KB, thinking, text, a tool call per turn), grown in the temp directory by 20 appends
of 25 to 31 MB and followed by a process of its own after each (`ARC_FOLLOW_MEASURE=1`, `transcript-follow.local.test.ts`), and deleted after:

| After round | File | Appended | Wall | CPU | CPU per appended MB | Peak RSS | Calls | Cursor |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | 25 MB | 25.4 MB | 34 ms | 0.03 s | 0.001 s | 123 MiB | 7 | 19.8 KB |
| 5 | 142 MB | 30.2 MB | 60 ms | 0.05 s | 0.002 s | 169 MiB | 9 | 24.3 KB |
| 10 | 285 MB | 31.0 MB | 69 ms | 0.06 s | 0.002 s | 214 MiB | 9 | 24.5 KB |
| 15 | 424 MB | 25.8 MB | 74 ms | 0.05 s | 0.002 s | 214 MiB | 7 | 24.5 KB |
| 20 | 563 MB | 26.4 MB | 51 ms | 0.05 s | 0.002 s | 214 MiB | 8 | 24.5 KB |

CPU per appended MB stays between 0.001 and 0.004 s from the first round to the last, with the file 20 times larger; the peak RSS of the follower
process rises while its heap warms up (the 4 MiB read, the largest lines) and stays at 214 MiB from round 8 to round 20. A fresh process
given the cursor saved after round 10 (offset 299 MB) followed the remaining 264 MB in 77 calls, 0.99 s wall, 0.63 s CPU, peak RSS 211 MiB, and
its 2,112 observations hash equal to the uninterrupted run's.
A test fails if a call reads a byte before its cursor other than the 256 of the digest, and checks the bytes read are the new bytes plus the digest
and at most one unfinished line (`transcript-follow.test.ts`).

**Codex** (`packages/agent-provider-codex/src/native-timeline.ts`, `communication-segment.ts`). The cursor is the id of the last turn given, the byte
`k` of the thread's rollout file where the records of the next turns begin and, while a follow begun with `fromStart` catches up, the native
cursor of the next ascending page of ten turns. With no cursor it reads one page of two turns without their items (`itemsView: notLoaded`) and
remembers the newest finished turn, and for `k` the end of the rollout (a stat), or, when the newest turn still runs, where it began (found by the
timestamps of the lines, a few reads of at most 1 MiB). Later calls read newest-first pages (two turns, then ten) until the turn the cursor names,
with their items, so the work is the new turns plus at most the rest of one page; a turn still in progress waits until it ends; a server that no
longer holds the cursor's turn answers `reset`. No thread is resumed and no turn starts. All follows of a provider share one connection: the shared
app-server's socket, or one app-server process of its own, made by the first follow, kept while follows come and closed after 30 s without one;
a connection that failed on anything but an answer is replaced by the next follow. A follow with nothing new is one `thread/read` and one
`thread/turns/list`, never a process.
The agent-to-agent messages of the turns come from the rollout file (`communication-history.ts`). A follow scans the rollout only from `k` to the
start of the first later turn (so each byte of a finished turn is scanned once, and a running turn's bytes again when it ends), reads the first line
of the file for the thread's identity, and never the bytes before `k`; the records it keeps are those of the scanned bytes, never the file. The
rollouts of peer threads (a parent, sub-agents) are scanned from the moment the page's first turn began, found by time, to their end. A call
that gives no turn reads no rollout at all. What this leaves out against a whole-file reread: the communication of a fork's inherited base turns
(only its first line is read, for the agent path) and the unparsable-line diagnostic of the part of a rollout not scanned.
What the app-server costs per call (codex-cli 0.177.3 on this Mac, a thread whose rollout file is 344 MB, 10,274 lines): the first
`thread/turns/list` of a new app-server process took 128 ms and the server's RSS went from 62 to 70 MiB; later calls for the newest turn took 1 to 2 ms;
a page of ten full turns took 67 ms and returned 4.3 MB (server RSS 86 MiB). So the server's cost follows the turns it returns, not the file's size;
it does not re-read the rollout from its start per page. Our own code, measured on the same 344 MB thread through the real app-server
(`/tmp` script, not in the tests):

| Call | Wall | CPU | Process RSS |
|---|---:|---:|---:|
| First follow, no cursor (starts the app-server, one page of two turns, a stat of the rollout) | 582 ms | 0.01 s | 62 MiB |
| A follow with nothing new, the first | 12 ms | 0.00 s | 63 MiB |
| A follow with nothing new, steady state (mean of 50) | 4.7 ms | 2.5 ms | 93 MiB |
| Time search for where a turn began in the 344 MB file | 2 to 9 ms | 0.00 s | 99 MiB |
| A follow giving the 3 newest turns, which hold 83 MB of the rollout (177 observations), scanning from byte 260,868,292 | 294 ms | 0.26 s | 333 MiB peak 337 |

The previous reader scanned the whole file on its first call per thread per process (0.84 s wall, 0.80 s CPU, about 480 MiB) and each cache miss
again. Now no call reads the file from its start: the scan covers the 83 MB of the turns given and nothing else, and the same call runs under
`node --max-old-space-size=96` (the RSS above is buffers of the lines scanned, freed after; the heap stays under 96 MiB). The 2.5 ms CPU of an idle
follow is the two requests and their parsing.
