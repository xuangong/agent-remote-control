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
- M4. `remember` writes a private note by default. `remember_about_person` proposes a shared note by default. The following move and deduplication rules describe private memory. `replace` names an entry of any tier, by id or exact text. The entry keeps its id and moves to the tier named, or stays in its own tier. The same text twice is one entry, which moves when another tier is named. A profile write past either cap is refused with the cap and what to do. (Tests: relay-core `memory-tiers.test.ts`; `bot-memory.test.ts` > "adds, replaces and forgets profile facts…", "writes a note unless a tier is named…"; `account-library.test.ts` > "refuses a profile fact past 24…".)
- M5. A bot's profile stays on its record, which the person edits in the bot's details (at most 24 there). Its log and notes live in its inbox (`TeamInbox.memory`). The person's profile is `AccountLibrary.about`, and their log and notes are `aboutShelf`. Only the bot writes its own memory; a sub-session and another bot write none. (Tests: `bot-memory.test.ts` > "writes only the memory of the bot that calls…", "writes a note unless a tier is named…".)
- M6. The person's whole-list edit (`about_set`) never cuts: what passes the profile cap moves to the log. `about_forget` removes one entry of any tier. (Tests: `account-library.test.ts` > "moves what the person sets past the profile cap to the log…"; `account-library-calls.test.ts` > "keeps a bot's note about the person out of every bot's instructions…".)
- M7. A self-review keeps project preferences in the assistant profile. A quoted suggestion for the account requires confirmation in Settings. Historical review entries still count against their original caps. New suggestions have a separate limit of 30. (Tests: `review.test.ts`.)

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
3. Share a confirmed global proposal through Settings. For a historical replacement, recreate the independently confirmed global wording as a separate entry in its intended tier. Legacy journal actions for account entries are disabled. They cannot reliably distinguish an earlier proposal from an approved fact or a duplicate addition from an original.
4. After verifying the intended copies, remove only the matching misplaced entry. Check another assistant's next standing update, fresh start and recall. Earlier transcripts and Controller-local queues can still contain old instructions.
5. Keep the scope filter and proposal storage when reverting other code. Never load an old backup into an unguarded reader. Keep the original backup offline. Filtering applies to the restored working copy and subsequent Relay delivery.

## Assistant proposals and owner decisions

`remember_about_person` and `forget_about_person` return `{pending: true, proposal}` for accepted requests. Self-review can propose additions only. All use `aboutProposals`, outside the profile, log, notes, standing instructions, recall, Host share and review inputs. Only the owner sees the list. A direct repeat of the same normalized request by its author reuses the pending ID. Duplicate live facts, implied moves, and duplicate review submissions are refused. Rephrasing still requires approval.

The owner endpoint `POST /v1/remote/chains/action` checks the owner before and after reading the body. Only its `about_decide` action can approve or dismiss a proposal. The action carries a single-use proposal ID and the displayed `aboutVersion`. It cannot replace the proposed text. Approval rechecks the target ID, text and tier, and applies the change, consumes the proposal and records the receipt in one serialized library commit. The last 30 `aboutApprovals` include the proposal, bot ID, action, resulting version, fact ID and time without retaining deleted text. These are owner-route records within the Relay's trust boundary. A Host tool cannot assert approval.

A change to a target invalidates outstanding edits and removals even if the person later restores the same wording. A note's lifetime starts at approval. The owner's ordinary `about_set` and `about_forget` still work directly and carry the displayed version. A stale request requires a refresh. Review Undo only withdraws a matching outstanding review proposal, never an approved fact. Synthetic coverage lives in `account-library-calls.test.ts`, `account-library.test.ts`, `team-service-library.test.ts`, `broker-state.test.ts`, `review.test.ts` and `AboutSettings.test.tsx`.

## Compatibility and rollback

- A missing version means zero on legacy state. Unversioned owner mutations are accepted only on an unversioned library. Once protected, even a zero version must be sent explicitly. Update the Relay and owner UI together. Earlier Hosts can submit requests but must understand that the response now means pending.
- Historical account facts marked `via: review` remain intact and hidden from assistants. Whole-state validation and broker loading mark the in-memory copy with an explicit version even when zero. The next persisted snapshot protects inactive accounts too. A strict older reader rejects this extended library instead of distributing its contents. Keep every field intact during recovery. Use a rollback build retaining the library schema, proposal gate and delivery filters. An untouched pre-upgrade backup has no such protection.
- A historical direct write without the review mark cannot be distinguished reliably from a legitimate shared preference. Existing visibility is preserved. The owner should verify scope separately. Neither display names nor absent receipts prove consent.


### Protected restore drill

Use only synthetic snapshots for this drill. The in-memory Relay and two Codex seats in `team-service-library.test.ts` exercise the saved state reader, the owner decision route in the broker and Host delivery. Run `pnpm test:unit agent-relay-core team-service-library.test.ts`.

1. Start with an existing shared preference and unverified review entries in the profile and log. Load a copy with the protected reader. Confirm inactive tenants receive the version marker and the source backup remains unchanged.
2. Approve one addition, leave an edit and removal pending, and round-trip the complete snapshot through JSON. Compare the restored library including IDs, text, tiers, version, pending requests and approvals. Confirm neither the Host share nor another assistant's recall receives the suggestions or unverified entries.
3. Reject missing and stale owner versions. Reject inconsistent receipts, including a receipt ahead of the saved version. Never retry an invalid load with an empty store or a projection of the original.
4. If an earlier reader rejects the snapshot, stop the downgrade before serving clients. Keep the source unchanged and reopen the complete snapshot using a build that includes the protected reader, owner decisions and delivery filtering. Restore the latest complete snapshot, since a self-consistent older backup alone cannot reveal subsequent decisions.
5. Approve the edit using the restored ID and version. Restart again. Check that the competing removal and a replay of the edit both fail and only the approved values are delivered.

A cross-version check should first verify that the earlier reader accepts its own fixture. Then try the version-marked, pending, approved, replacement-pending and dismissed snapshots. The strict reader must reject all five. Its owner client must omit the unsupported library. Its standing instruction renderer must receive only approved facts from a protected Relay. The separate queue drill below covers previously generated Relay inputs.


### First restore of an offline backup

1. Keep the original backup immutable. Start from a copy using the protected reader and keep Hosts disconnected during inspection. A pre-upgrade backup can be accepted by an unprotected version and must never be served by it. Check all tenants, including accounts that have no active assistant.
2. Confirm that historical review rows retain their IDs, text and provenance in the owner view. Verify that the Host share, initial standing instructions and recall contain only confirmed account facts. Keep unresolved entries for owner review. Do not infer the project from wording.
3. Before reconnecting Hosts, inspect a synthetic first poll of the restored queue. The broker rebuilds delivery from its working copy before any Host poll. It checks the account section of framed inbox standing instructions, updates and self-review briefs against the current shared profile by ID and value. Stale update rows become withdrawals by ID. Private memory rows and ordinary messages, including quoted frames, remain unchanged. Never purge messages by matching a phrase.
4. Compare each changed generated input with the offline copy by Team, seat and original message ID. Keep the original Controller seat files and operation cache, including evidence newer than the backup. Never assign a new delivery ID or split a past batch to replay it. A changed queued, dispatching or unknown message becomes `canceled` with `RESTORE_DELIVERY_HOLD` in its error field. Cancellation stops delivery while the execution outcome remains unverified. The original target, if known, stays bound. Preserve the source backup for original errors and text. The Relay retains these records inline across restarts and refuses even a repeated claim from an old Host. They count toward the 2 MiB Team storage bound. The active queue keeps all 200 slots and its 128 KiB input budget. A full Host view prioritizes active messages. A protected Controller uses the seat's read response to reconcile any displaced holds by ID without their bodies. An earlier Controller may need to wait for a free slot or upgrade. An older Relay that only accepts 200 stored rows can quarantine an expanded record. Use the protected reader for recovery. An already accepted native queue entry remains subject to its normal safety checks.
5. Use a protected Controller to reconcile. It settles a matching later receipt by original ID without a native send. The Relay requires the bound recipient, or the resolved seat if the backup had no binding, and a rejection or a started or handled acceptance. Missing, mismatched and intermediate evidence leaves that entry held. Repeated final receipts are idempotent during receipt retention. A changed target requires separate review. Do not infer completion from a missing receipt or manually recreate an input. A backup already rekeyed by an intermediate build requires the original backup for reliable matching.
6. Confirm unrelated messages still flow. A held input alone does not count as active work for maintenance. A matching local unknown effect still prevents succession. A protected Controller clears a canceled pending claim even on a sleeping seat. Older Controllers may need upgrading to reconcile automatically. For deliveries still eligible for a claim, the protected Controller verifies the returned identity, recipient and delivery metadata and uses the claimed body for both the durable receipt and native input. A protected Relay is required before connecting any Host. Quarantined inboxes and review teams stay withheld as whole records when their format cannot be validated.
7. Reconcile previously issued claims separately. The Relay cannot retract a reply already in flight, Controller-local copies, native input queues, model context or transcripts. Use a fresh session when old context must be excluded. Inspect a held review or standing input before initiating any new work that would replace it.

The synthetic cases in `team-service-library.test.ts`, `review.test.ts` and `team-dispatch.test.ts` cover the first poll, old claim requests, inconsistent claim responses, private and ordinary text, late receipts, idle and unknown seats and repeated restores. These checks cover recognized Relay frames. An undocumented producer or incompatible stored format requires separate inspection before connecting a Host.
