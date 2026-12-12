# Message search: one search over every chat's text
Modules: `packages/agent-remote-protocol/src/message-search.ts` (the route's contract and the match rule, fixture `fixtures/message-search.v1.json`), `packages/agent-remote-journal/src/text-index.ts` and `journal-text.ts` (the text index and what the journal puts in it), `packages/agent-remote-journal-sqlite/src/sql-text-index.ts` (the index in SQLite), `packages/agent-relay-core/src/search-routes.ts` and `host-journals.ts` (`search`), `packages/agent-relay-core/src/journal-partition.ts` (the Cloudflare partition's `search`), `packages/agent-client/src/client/message-search.ts` and `device-store.ts` (`scan`), `packages/agent-remote-lab/src/shell/CommandPalette.tsx`, `shell/message-results.ts`, `app/useMessageSearch.ts`, `app/message-search-sources.ts`, `conversation/ConversationTimeline.tsx` (reveal with older history). Gap D1 of `docs/superpowers/specs/2026-12-12-im-standard-audit.md`, slice R4.

| Clauses | Gaps when written | Closed by a test | Not tested, with the reason |
|---:|---:|---:|---:|
| 21 | 21 | 21 | 0 |

## How established products do it, and what we take
- **Telegram.** Global search is a server call (`messages.searchGlobal`) over every chat the account can read, answered newest first and paged by an offset (date, peer, message id); the clients also search their local message cache, so a phone without a connection still finds what it holds. A result opens the chat scrolled to the message, with the older history around it loaded on demand.
- **Slack.** Search is a server-side full-text index per workspace (`search.messages`), fed as messages are posted, with access checked per channel at query time; results show the channel, the sender and an excerpt with the words highlighted, and "jump to message" opens the channel at that message. Slack trims what free workspaces can search by age, not by query.
- **WeChat and iMessage** search only on the device (SQLite FTS on WeChat, Spotlight on iMessage), because the server keeps no history. Ours keeps history in the Relay's journals, so it can take the Telegram and Slack shape.
- **What we take.** One server index fed incrementally by the store that already holds the history (the journal), access checked at query time from the Relay's own bindings, newest first, an excerpt with marked words, a result that opens the chat at the message, and device matches while offline. We do not rank by relevance and do not page: a palette shows the newest matches, at most 50.

## A general primitive
- C1. `TextIndex` (`text-index.ts`) indexes short documents named by `group`, `scope` and `key`: a document is put, replaced or removed on its own, a scope (a session) is removed whole, and nothing is ever rebuilt. The journal is one owner of documents (`applyJournalText`); another owner of text, such as a whiteboard, keeps its own documents in another index of the same kind (`SqlTextIndex` takes a table name).
- C2. `MemoryTextIndex` and `SqlTextIndex` follow the same rules: one conformance suite (`journalStoreCases` in `agent-remote-journal/src/testing.ts`) runs against the memory store and the SQLite store.

## Inputs and outputs
- C3. `GET /v1/search?q=<words>&limit=<n>`: `q` once, 1 to 256 characters after trimming; `limit` 1 to 50, default 20; any other parameter is refused with 400; another method is refused with 405. The answer is `MessageSearchResult`: matches (Host, Provider, native session id, journal item key, `at`, excerpt with highlight ranges) and `complete`.
- C4. The match rule is the same on the Relay, in memory and on the device (`messageSearchTerms`, `messageMatchesTerms`): the query's words, lower case and without repeats, at most 8, must each appear in the message, in any order; a word of one or two characters and Chinese text match as substrings.
- C5. The excerpt is at most 160 characters around the first match, on one line, with `…` where it was cut, and marks every word it shows as `[start, end)` ranges in order and apart; a lower case that changes the text's length marks nothing rather than marking the wrong letters.
- C6. The item key of a match is the key the timeline entry carries (`timelineEntryKey`), so a client finds the entry by it.

## What is indexed
- C7. Only conversation text: the text of `user_message` and `assistant_message` items. Tool calls, commands, their output, reasoning, interactions and answers are never indexed.
- C8. Credentials are replaced with `•••` before text reaches an index, by shape, not by vendor: private key blocks, the password of a URL, the value of a Bearer or Basic scheme, the value of a field named like a secret (password, secret, token, API key, access key, private key, credentials, auth), and opaque runs that read as generated keys (20 characters or more mixing upper case, lower case and digits; 16 or more of upper case and digits with a letter past F). Words, commit hashes, upper-case hex, paths and dated file names stay. A search never finds a replaced value and an excerpt never shows one.
- C9. A document keeps at most 8 KiB of text; only the first 9 KiB of a longer message is read, so a key that crosses the cut is replaced whole.

## States and transitions
- C10. The index follows the journal in the store's transaction: an appended or rewritten message is put, a removed item is removed, a replacement removes the session's documents first, deleting a session or a Host prefix removes its documents. An item whose body was evicted keeps what is indexed.
- C11. A journal stored before the index existed is indexed when a search reaches it: at most 16 sessions a search (`JOURNAL_TEXT_BACKFILL_SESSIONS`), then marked whole, so an old store becomes searchable over a few searches and no search does unbounded work. A database written without the index opens as it is: every index table is created when missing, and an FTS5 table created over stored documents is filled from them once.
- C12. A new message is applied without reading the rest of its session (only a session not yet marked whole is read once).

## Limits
- C13. The index is incremental and bounded per Host: each Host's documents count against 64 MiB (`TEXT_GROUP_MAX_BYTES`, raised from 32 MiB so eight months of a Mac's chats fit with the history backfill, history-backfill.md C9, text and keys in UTF-8), and the Host's oldest documents are dropped first; one Host never takes room from another. An account's bound is the sum over its Hosts, the same unit as the journal's own 1 GiB per Host (journal C14); on Cloudflare each Host's partition is its own SQLite database.
- C14. In SQLite, an FTS5 table with the trigram tokenizer indexes the documents as external content; words of three characters or more are matched through it, shorter ones with `LIKE`; without FTS5 every word is matched with `LIKE` with the same results. Node's `node:sqlite` and the Durable Object's SQLite both have FTS5 with the trigram tokenizer.

## Access and errors
- C15. The route searches every Host the caller may use, each in its own queue after the publications before it, in parallel, and merges the matches newest first, cut to the limit. The owner sees every chat of a Host; a person a Host is lent to sees only the chats they started; access is asked again after the Hosts answer.
- C16. A Host whose search fails, or a Relay without journals, makes the answer `complete: false` instead of failing it.
- C21. The answer carries `reach` (ms since the epoch) when a Host searched told the Relay how far its Controller's history backfill reached (`journal_backfill`): the latest reach of the Hosts the caller may use that told one, and nothing when none did or the backfill is done (`reach: null`). The Relay keeps the reach per Host in memory, in the journal service on a Node Relay and in the `primary` Relay object on Cloudflare (the object that holds the Host's uplink and answers the search); a Controller tells it again after it reconnects (history-backfill.md C11).

## The client
- C17. The palette searches message text 200 ms after the last keystroke, for a query of two characters or more; a newer query aborts the search before it, so typing a word sends one search, and the list never shows another query's messages. Messages are listed last, under Messages, with the chat's name and the excerpt with its words marked; while the search runs the palette says "Searching messages…".
- C18. When the Relay cannot be reached, the device's own chats are searched by the same rule (`DeviceStore.scan` reads records from memory, then from disk one at a time without keeping them); when the Relay's answer is partial the device's matches are added, each message once. The palette then says "Offline: only messages on this device". The device is searched only while its stored rows may be shown (`storedRowsRelay`).
- C19. Choosing a match opens its chat where the palette opens that chat (its assistant in Bot mode, else its session in Window mode) and asks the timeline to show the message: a timeline that does not hold it loads older pages one at a time until it does, and stops when a page brings nothing older.
- C20. The search code loads with the first search, outside the App chunk, so the first paint does not carry it.

| Clause | Test(s) that prove it |
|---|---|
| C1 | `text-index.test.ts` > "the memory text index" > "indexes nothing for a text with no words, and replaces a document put again"; `sql-journal-store.test.ts` > "the message text index of the SQLite store" > "applies a new message without reading the rest of the session" |
| C2 | `journalStoreCases` (memory, SQLite, SQLite without FTS5): "finds the text of messages in every session under a prefix, newest first, and in no other Host", "follows the journal: a rewritten message, a removed item, a replacement and a deletion" |
| C3 | `message-search.test.ts` (protocol) > "reads every valid search request of the fixture, and none of the invalid ones", "accepts every valid answer of the fixture and the exchange, and none of the invalid ones"; `search-routes.test.ts` > "answers the exchange of the contract fixture", "refuses every invalid request of the fixture with 400, and another method with 405" |
| C4 | `message-search.test.ts` (protocol) > "matches every word of a query in any order, whatever its case"; conformance > "finds words of one or two characters, and Chinese text"; `message-search.test.ts` (client) > "finds messages by every word, newest first, with the entry key the timeline reveals" |
| C5 | `message-search.test.ts` (protocol) > "cuts an excerpt around the first match, on one line, and marks every word it shows" |
| C6 | `message-search.test.ts` (client) > "finds messages by every word, newest first, with the entry key the timeline reveals"; E-flow E46 `e46-message-search.e2e.ts` (the chat opens at the match, Chromium and WebKit) |
| C7 | conformance > "indexes only what people and agents wrote, never a tool call or its output" |
| C8 | `text-index.test.ts` > "what a text index never keeps" > "replaces %s" (11 shapes), "leaves %s alone" (7 kinds of text); conformance > "never finds a credential pasted into a message, and never shows one"; Cloudflare `journal-partition.workers.test.ts` > "finds message text through /v1/search with FTS5 in the partition, ..." (a token field is not found) |
| C9 | `text-index.test.ts` > "keeps the start of a long text and replaces a key that crosses the cut whole", "reads only the start of a very long message" |
| C10 | conformance > "follows the journal: a rewritten message, a removed item, a replacement and a deletion", "keeps finding a message whose body was evicted, and after the store is opened again", "deletes the text under a Host prefix with its journals" |
| C11 | `sql-journal-store.test.ts` > "indexes a journal database written before the index existed, a bounded number of sessions a search", "fills an FTS5 table created over documents stored without it"; Cloudflare `journal-partition.workers.test.ts` > "... and finds a journal written before the index existed after a restart"; Cloudflare old-state load (`journal-partition.workers.test.ts`, the index tables dropped, then a restart) |
| C12 | `sql-journal-store.test.ts` > "applies a new message without reading the rest of the session" |
| C13 | `text-index.test.ts` > "keeps each group within its budget, dropping that group's oldest documents first"; `sql-journal-store.test.ts` > "keeps the text of each Host within its budget, dropping that Host's oldest messages first" |
| C14 | `sql-journal-store.test.ts` > "uses FTS5 with the trigram tokenizer on Node"; the store cases run as "the SQLite store without FTS5, searching with LIKE"; Cloudflare `journal-partition.workers.test.ts` (the `journal_text_fts` table is `fts5 ... trigram` in workerd) |
| C15 | `search-routes.test.ts` > "merges the matches of every Host the owner may use, newest first, and cuts them to the limit", "shows a person a Host is lent to only the chats they started, and nothing of a Host not lent to them" |
| C16 | `search-routes.test.ts` > "says the answer may miss chats when a Host cannot be searched or the Relay keeps no journals" |
| C17 | `CommandPalette.test.tsx` > "message text" > "is searched a moment after typing, listed after the names with the words marked, and opens its chat", "sends one search for a word typed quickly, and aborts the search of a query that changed", "is not searched for one character, and says when only this device was searched" |
| C18 | `message-search.test.ts` (client) > "reads every record of the Relay, from memory and from disk, newest first, and keeps what it read from disk out of memory", "answers from the device when the Relay cannot be reached, and adds the device to a partial answer, each message once", "stops when the search was given up"; `CommandPalette.test.tsx` > "is not searched for one character, and says when only this device was searched" |
| C19 | `SessionWorkbench.test.tsx` > "an entry a message search asks to reveal" > "loads older pages one at a time until the timeline holds the entry, then shows it", "stops when a page brings nothing older"; E-flow E46 |
| C20 | the lab build's bundle budget (`message-search-sources` is its own chunk); E46 |
| C21 | `search-routes.test.ts` > "says how far a Host's history backfill reached ..."; `journal-uplink.test.ts` > "keeps the reach the Controller tells for its Host, replaces it, and forgets it once the backfill is done"; `host-journals-backfill.test.ts` > "the reach of a backfill"; Cloudflare `journal-partition.workers.test.ts` > "takes a history backfill with items without their detail ..." |

Gaps: none.

## What the index covers
The index holds the text of what the journal holds: every message written while a session was published (appended live), and the
newest window a Controller offers when a session opens (200 rows in E46), plus the older pages a reader loaded. Native history older
than that window, never opened through the Relay, is not indexed until a page loads it; on a device without a connection, the device
store covers the chats it keeps. Publishing a session's whole native history into the journal in the background would close this,
and is a Controller change outside this component.

## Measurements
E46 on this Mac (2026-12-12), a chat of 600 rows with the match 150 rows from the end, 100 rows on its first screen:

| Browser | Relay search (`GET /v1/search`) | Palette result after typing (includes the 200 ms pause) | Open at the match (loads older rows) |
|---|---:|---:|---:|
| Chromium | 4 ms | 288 ms | 279 ms |
| WebKit | 5 ms | 288 ms | 418 ms |

The App chunk grew by 0.8 KB gzip (608.8 to 609.6 KB of its 610 KB budget); the search code is a chunk of its own (2.2 KB gzip).
