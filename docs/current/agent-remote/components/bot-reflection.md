# Bot reflection: a read-only review that saves what is worth keeping, with a journal the person undoes
Module: `agent-relay-core/src/review.ts` (gate, model, prompt), `routines.ts` (the `review` system routine, `countTurn`, `reviewDue`), `bot-review.ts` (`record_review`, undo), `agent-remote-protocol/src/review.ts` and `write-scan.ts`; the Host: `agent-controller/src/review-reading.ts` and the review tools in `team.ts`; the page: `agent-remote-lab/src/conversation/assistant/ReviewCard.tsx`. Design: `docs/superpowers/specs/2026-11-30-bot-reflection-and-style-design.md`.

| Clauses | Gaps when written | Closed by a test | Not tested, with the reason |
|---:|---:|---:|---:|
| 13 | 0 | 13 | 0 |

## Purpose
- B1. A standing bot whose provider declares `sessionAccess.readOnly` has one system routine `review` (quiet, 10 minutes, at most 3 runs a day). The Relay creates it when the bot's first counted turn ends; a provider without the declaration has none, and the details say why. (Tests: `review.test.ts`, `remote-host-security.test.ts`.)

## Guarantees
- B2. A turn counts only when its chain was started by the person or by another bot; a routine, an event or a review never feeds itself. A review runs only with at least 6 counted turns and 4 hours since the last one, and otherwise writes no run row. (Tests: `review.test.ts`, `e26-self-review.e2e.ts`.)
- B3. A review does not run while the account switched reflection off, all unattended work is paused, the bot's review is paused, or the budget, absence or provider window refuses; a refusal after the gate is a skipped run with its reason. (Tests: `review.test.ts`.)
- B4. A review runs in a read-only sub-session. Automatic selection uses the cheapest priced model listed by the worker provider on the same Host. Without a priced model the review requests the provider default and records why. A saved model that cannot be confirmed for a switch to Codex fails before dispatch and remains saved. With no list, GPT, Codex and o-series names can carry across providers. Custom names require confirmation. (Tests: `review.test.ts`.)
- B5. A review ends silently: its final line is the run's reason, no result and no cancellation reach the bot, and no turn of the bot starts. (Tests: `review.test.ts`, `e26-self-review.e2e.ts`.)
- B6. A review session has exactly four tools: `communicate_update`, `read_main_session`, `list_skills` and `record_review`. It reads at most 60,000 characters of the conversation and is told when the limit is reached. (Tests: `task-worker.test.ts`, `review-reading.test.ts`.)
- B7. `record_review` makes at most 3 memory writes, 2 about-you writes and 1 skill; each item is applied or rejected on its own, through the same scan as the bot's own tools; it adds or replaces by id and never deletes. (Tests: `review.test.ts`, `review.test.ts` in the protocol, `write-scan.test.ts`.)
- B8. A fact about the person needs a quote of at most 120 characters that the Host found verbatim in something the person wrote in the pages that review read; text from a tool, a file, another assistant or a framed input never counts. (Tests: `review-reading.test.ts`, `task-worker.test.ts`, `review.test.ts`.)
- B9. A review's writes carry `via: review`, the bot as author and the time; the bot is told by a note with its next input from the Relay, marked "on review", never by the whole standing text. (Tests: `review.test.ts`, `review.test.ts` in the protocol, `e26-self-review.e2e.ts`.)
- B13. The review prompt is its sub-session's brief, so it always fits `TASK_BRIEF_LIMIT` (8000 characters): the rules first, then the lists in order of need (memory, which only this prompt shows; about-you; skills, which `list_skills` reads), each list cut where the room ends with a line saying how many rows it left out. Found 2026-12-11: the coordinator's reviews (runs 43 to 45) failed with "A Team record is invalid." because a full memory made the prompt longer than a brief may be, so the review sub-session could not be recorded. (Tests: `review.test.ts` > "a review of a bot with a full memory", "always fits a sub-session's brief".)
- B10. The journal keeps the latest 30 writes. Undo puts the old text back, or removes an added item, only while the item still reads what the review wrote; otherwise nothing changes and the person is told. (Tests: `review.test.ts`, `bot-details-panel.spec.ts`.)

## Errors and refusals
- B11. A computer that stays away more than 6 hours skips the review as "host away" and keeps the counters, so the next quiet window reviews. (Tests: `review.test.ts`.)

## Page
- B12. The Routines tab shows one Self-review card (switch, model, last run with its ≈ cost, journal with Undo or Restore), the Setup tab marks a review's memory fact "On review", Settings marks facts and skills it added, and the Unattended work section holds the account switch, in English and Chinese at 280, 360, 440 px and on a phone. (Tests: `bot-details-panel.spec.ts`, `library.spec.ts`, `storage-library-state.test.ts` for stored state.)

| Clause | Test(s) that prove it |
|---|---|
| B1 | `review.test.ts`, `remote-host-security.test.ts` |
| B2 | `review.test.ts`, `e26-self-review.e2e.ts` |
| B3 | `review.test.ts` |
| B4 | `review.test.ts` |
| B5 | `review.test.ts`, `e26-self-review.e2e.ts` |
| B6 | `task-worker.test.ts`, `review-reading.test.ts` |
| B7 | `review.test.ts`, `write-scan.test.ts` |
| B8 | `review-reading.test.ts`, `task-worker.test.ts`, `review.test.ts` |
| B9 | `review.test.ts`, `e26-self-review.e2e.ts` |
| B10 | `review.test.ts`, `bot-details-panel.spec.ts` |
| B11 | `review.test.ts` |
| B12 | `bot-details-panel.spec.ts`, `library.spec.ts`, `storage-library-state.test.ts` |
