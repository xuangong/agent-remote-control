# Bot tools: reading another session, content only
Module: `agent-controller/src/session-reading.ts` (`readSession`, `contentLines`, `ReadCursors`, `readQuery`, `READ_HELP`, `READ_PROPERTIES`), used by `bot-tools.ts` (`read_sub_session`, `read_bot`, `readAs`) and `team.ts` (`read_main_session`); the page port `host.ts` (`read`: a timeline request to the session). Tests: `session-reading.test.ts`, `bot-tools.test.ts` > "reading a sub-session and reading a bot"; e2e `e43-content-reads.e2e.ts`.

| Clauses | Gaps when written | Closed by a test | Not tested, with the reason |
|---:|---:|---:|---:|
| 7 | 0 | 7 | 0 |

The cause found on 2026-12-11 (item 61): a bot reading another session got the session's last 20 entries whole, each tool call with its output, up to 48,000 characters a read. A coordinator following a sub-session through its reports read the same tool output again each time. That was a main driver of its context and cost.

- RD1. Content only by default, the rule of the conversation's content-only mode (conversation-column V17). A read returns every message in the order it was written: the person's (`person`), framed input (`input`), the agent's (`agent`) and letters (`letter`, `from`, `to`). The steps between two messages (tool calls and their output, thinking, todos, requests, notices) are one work line, `work`, that names them ("Bash ×2, Read"). It counts failed steps (`failed`) and gives their seq range (`seq: "5-6"`). It never carries a tool's input or output. A line names its turn where a turn starts. (Tests: `session-reading.test.ts` > "contentLines", "returns content only by default…".)
- RD2. Only what the reader has not read yet. The Controller keeps, per reader and per session read, the seq of the last entry served (`ReadCursors`, at most 1,000 pairs, for the Controller's life). A reader with a place gets the entries after it, across pages, in order. With nothing new it gets `lines: []` and "Nothing new since your last read." A message still being written comes again once it grew. A replaced session (another epoch) reads the recent page again, marked `reset`. `unread: false` reads the recent page again. A reader without a place (a first read, a restarted Controller) reads the recent page, 20 entries. (Tests: "gives a reader only what it has not read yet…", "returns a message again while it is still being written", "catches up through several pages…", "reads the recent page again when the session was replaced…"; `bot-tools.test.ts` > "reads content only, what the reader has not read yet…".)
- RD3. A time range. `since` and `until`, ISO times, keep the entries written in that range; `since` reads back past the recent page, at most 10 pages. A time that is not one is refused with an example. A read with `until` or `before` leaves the reader's place where it was. (Tests: "keeps a time range…", "a read up to a time leaves the reader's place where it was", "refuses a time that is none…".)
- RD4. Details on request. `detail` reads steps whole: by `seq` (with `to_seq` for a range, as a work line gives it), by `turn`, or by `tool` (a tool's name or call id), from the tail back, at most 10 pages. When nothing matches it says so. `view: "full"` returns the whole entries of a read, as before. (Tests: "reads steps whole on request…", `bot-tools.test.ts` (view full).)
- RD5. Bounded. A read serves at most 48,000 characters, from the oldest line or entry. When it stops it says `more`, and the reader's place moves only past what it served, so the next read goes on from there. (Tests: "serves within the read budget…".)
- RD6. The same arguments and words in every read tool. `read_sub_session`, `read_bot` and `read_main_session` take `view`, `unread`, `since`, `until`, `detail` and `before`, and their descriptions say how a read works and name the detail query (`READ_HELP`). `read_sub_session` keeps `mode: last_turn` and `max_turns`. A self-review's `read_main_session` keeps its whole entries and its own read limit (the review reader). (Tests: `bot-tools.test.ts` > "reads content only…" (schemas and descriptions of both bot tools), "reads a sub-session by id or name…"; e2e `e26-self-review.e2e.ts`.)
- RD7. Measured on a real session. The coordinator follows one of its sub-sessions through its last five reports (this item's own sub-session, 276 entries, real tool outputs). Read as before, the five reads are 148,580 characters. Content only and unread, they are 4,477 characters, 97% less. Reading the recent page as content each time, they are 8,877. E43, on the real Relay and Controller with a scripted provider, reads: content 993 B, nothing new 116 B, the whole page 41,613 B, one tool call in detail 19,759 B. (Tests: `e43-content-reads.e2e.ts` asserts content is under a tenth of the whole page; the real-session figures from the measuring script of item 61's report.)

| Clause | Test(s) that prove it |
|---|---|
| RD1 | `session-reading.test.ts` > "contentLines" (2), "returns content only by default: the words of the turn and no tool output"; e2e E43 |
| RD2 | `session-reading.test.ts` > "gives a reader only what it has not read yet…", "returns a message again…", "catches up through several pages…", "reads the recent page again when the session was replaced…"; `bot-tools.test.ts` > "reads content only, what the reader has not read yet…"; E43 |
| RD3 | `session-reading.test.ts` > "keeps a time range…", "a read up to a time leaves the reader's place…", "refuses a time that is none…" |
| RD4 | `session-reading.test.ts` > "reads steps whole on request…"; `bot-tools.test.ts` (view full); E43 (detail by seq) |
| RD5 | `session-reading.test.ts` > "serves within the read budget…" |
| RD6 | `bot-tools.test.ts` > "reads content only…", "reads a sub-session by id or name…"; `e26-self-review.e2e.ts` |
| RD7 | `e43-content-reads.e2e.ts` |

## Mutations the tests catch
| Clause | Mutation | Test that fails |
|---|---|---|
| RD2 | the reader's place is never read (`seen = false`) | `session-reading.test.ts` (5 tests), `bot-tools.test.ts` > "reads content only…" |
