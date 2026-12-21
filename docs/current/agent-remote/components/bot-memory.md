# Bot memory: tiers and recall
Module: `agent-remote-protocol/src/memory-tiers.ts` (tiers, caps, `fitProfile`, `noteExpiry`, the shelf schema), `bots.ts` (the profile in the standing instructions); `agent-relay-core/src/bot-memory.ts` (`settledTiers`, `rememberIn`, `forgetIn`, `recallIn`, `rankedIn`; pure), `bot-calls.ts` (a bot's `remember`, `forget`, `recall`), `account-library.ts` (the person's facts), `bot-review.ts` (a self-review's writes); the Host: `agent-controller/src/bot-tools.ts` (`remember`, `recall`, `remember_about_person`); the page: `agent-remote-lab/src/features/settings/AboutSettings.tsx`, `conversation/assistant/MemoryList.tsx`. Design: `docs/superpowers/specs/2026-12-08-coordination-gaps-design.md` section 3.

| Clauses | Gaps when written | Closed by a test | Not tested, with the reason |
|---:|---:|---:|---:|
| 10 | 0 | 10 | 0 |

## Tiers
- M1. Memory has three tiers. **profile**: injected into every turn, at most 24 entries and 4,000 characters in total. **log**: dated, not injected; a bot keeps 500 entries and the person 200, and the oldest go first. **note**: dated and short-lived (1 to 30 days, 7 by default), not injected; a bot keeps 100 and the person 50. Every entry is at most 300 characters. (Tests: `memory-tiers.test.ts` in relay-core and protocol.)
- M2. The profile is the longest prefix of the stored list within its caps (`fitProfile`). A list saved before the tiers (a bot's 50 facts, the person's 30) loads unchanged. The overflow is read as log at once, by the instructions and by recall. The next write moves it to the log, dated at that write. Nothing is dropped. (Tests: relay-core `memory-tiers.test.ts` > "reads a list saved before the tiers…"; `bot-memory.test.ts` > "caps the profile at 24 entries…"; protocol `bots.test.ts` > "injects only the profile…".)
- M3. A note past its expiry is gone: it is never recalled and is removed at the next write. (Tests: relay-core `memory-tiers.test.ts` > "drops a note once it has expired…".)

## Writes
- M4. `remember` and `remember_about_person` write a note unless a tier is named. `replace` names an entry of any tier, by id or exact text. The entry keeps its id and moves to the tier named, or stays in its own tier. The same text twice is one entry, which moves when another tier is named. A profile write past either cap is refused with the cap and what to do. (Tests: relay-core `memory-tiers.test.ts`; `bot-memory.test.ts` > "adds, replaces and forgets profile facts…", "writes a note unless a tier is named…"; `account-library.test.ts` > "refuses a profile fact past 24…".)
- M5. A bot's profile stays on its record, which the person edits in the bot's details (at most 24 there). Its log and notes live in its inbox (`TeamInbox.memory`). The person's profile is `AccountLibrary.about`, and their log and notes are `aboutShelf`. Only the bot writes its own memory; a sub-session and another bot write none. (Tests: `bot-memory.test.ts` > "writes only the memory of the bot that calls…", "writes a note unless a tier is named…".)
- M6. The person's whole-list edit (`about_set`) never cuts: what passes the profile cap moves to the log. `about_forget` removes one entry of any tier. (Tests: `account-library.test.ts` > "moves what the person sets past the profile cap to the log…"; `account-library-calls.test.ts` > "keeps a bot's note about the person out of every bot's instructions…".)
- M7. A self-review keeps project preferences in the assistant profile. A quoted suggestion for the account requires confirmation in Settings. Historical and new review suggestions count against the same storage caps. (Tests: `review.test.ts`.)

## Injection and recall
- M8. The standing instructions and their update notes carry only the profile: the bot's and the person's shared facts. A previously delivered review suggestion is withdrawn by ID on the next delta. A write to the log or the notes sends nothing to any bot. (Tests: protocol `bots.test.ts` > "injects only the profile…", `standing-delta.test.ts`; relay-core `bot-memory.test.ts` > "writes a note unless a tier is named…", `account-library-calls.test.ts` > "keeps a bot's note about the person out…".)
- M9. `recall(query, tier?, about?, limit?)` searches every tier of the caller's own memory, and with `about: person | both` the shared entries in the person's tiers too. Self-review proposals are excluded from every tier and from future review prompts. Each word of the query found in an entry counts, and the whole query found counts once more. Newer wins a tie, and the profile counts as newest. An empty query lists the newest entries. 20 entries are answered by default and 50 at most. Each entry carries its id, tier, date, expiry and `about: person` when it is the person's. (Tests: relay-core `memory-tiers.test.ts` > "recalls by the words of the query…", "answers twenty entries by default…"; `bot-memory.test.ts` > "writes a note unless a tier is named…".)

## Page
- M10. Settings > About you shows the profile (at most 24, shared entries edited in place and proposals read-only with an explicit share action) and, folded below it, the log and the notes: notes first, newest log entries next, each with its date or expiry and the bot that added it, and a Remove that sends `about_forget`. The words are in English and Chinese. (Tests: `AboutSettings.test.tsx` > "folds the log and the notes below the profile…".)

`BOT_INSTRUCTIONS_VERSION` is 23: the base text names the tiers and `recall`.

| Clause | Test(s) that prove it |
|---|---|
| M1 | relay-core and protocol `memory-tiers.test.ts` |
| M2 | `memory-tiers.test.ts`, `bot-memory.test.ts`, `bots.test.ts` |
| M3 | `memory-tiers.test.ts` |
| M4 | `memory-tiers.test.ts`, `bot-memory.test.ts`, `account-library.test.ts` |
| M5 | `bot-memory.test.ts` |
| M6 | `account-library.test.ts`, `account-library-calls.test.ts` |
| M7 | `review.test.ts` |
| M8 | `bots.test.ts`, `standing-delta.test.ts`, `bot-memory.test.ts`, `account-library-calls.test.ts` |
| M9 | `memory-tiers.test.ts`, `bot-memory.test.ts` |
| M10 | `AboutSettings.test.tsx` |

## Historical scope and recovery

`via: review` identifies an automatic writer. It carries no approval decision or project scope. The filter applies to every assistant, including the originating one. It leaves stored entries intact. A preference held solely in the account therefore stops reaching its own project as well. Existing private copies continue to work.

Older reviews could replace a shared fact in place. The ID survives, but the previous value and metadata are overwritten. The new value stays private under the filter and the original shared preference remains unavailable. A review journal keeps only the last 30 writes per assistant. Its optional `before` stores text alone, without the prior author, scope, tier, expiry or review mark. Older deduplication could also record an existing fact as an addition. Neither a matching name nor an add record proves ownership. Lossless automatic classification or rollback is impossible from these records alone.

1. Before rollout, have the owner identify affected facts by ID and verify the originating assistant against the journal and independent evidence. Check any earlier global preference separately. Retain ambiguous proposals for inspection. Never bulk-share or bulk-undo them.
2. Copy project wording to the confirmed assistant's private profile first. Verify its presence and available capacity before removing the account copy. Confirm the private memory survives a fresh start and recall. If capacity or attribution is uncertain, pause that item's migration.
3. Share a confirmed global proposal through Settings. For a historical replacement, recreate the independently confirmed global wording as a separate entry in its intended tier. Legacy Undo can publish the previous text as a shared profile fact even if it was another proposal or an expiring note. Undo of a duplicate addition can delete the original. Avoid both shortcuts.
4. After verifying the intended copies, remove only the matching misplaced entry. Check another assistant's next standing update, fresh start and recall. Earlier transcripts and already queued text can still contain old instructions.
5. A rollback to a Relay that distributes every account fact exposes retained proposals again. Keep the filtering guard during rollback or resolve and segregate every proposal first. Reverting code cannot reconstruct overwritten facts.

## Direct tool boundary

A standing assistant can call `remember_about_person` without an owner approval field. The tool description directs project material to private memory. The Relay protects pending proposals against exact ID or normalized text changes and removal, but accepts fresh wording and changes to ordinary shared facts. A direct profile write reaches all assistants and direct notes and logs are searchable by all. The write scan cannot establish intent.

For an enforceable owner-only sharing policy, require an explicit owner action for new assistant-originated account writes, replacements and deletions. Keep proposed changes separate from live facts until approval and check the expected ID and version at that point. Preserve existing shared facts while awaiting that decision. This would change direct tool behavior and needs separate compatibility and migration coverage.
