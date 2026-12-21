# Background model: one policy for the model a bot's unattended work runs on
Module: `agent-relay-core/src/background-model.ts` (precedence, validation, reference cost; pure), `review.ts` (`cheapestModel`, the automatic rule), `routines.ts` (`resolveBackgroundModels`, `queue`), `unattended.ts` (the stored choices), `teams.ts` (the choices a view offers); `agent-remote-protocol/src/unattended.ts`, `routines.ts` (`RoutineRun.modelSource`) and `chains.ts` (`set_unattended`, `ChainView.backgroundModels`); the pages: `agent-remote-lab/src/features/settings/UnattendedSettings.tsx`, `conversation/assistant/ReviewCard.tsx`, `RoutinesList.tsx`. Related: `bot-reflection.md` (B4), `bot-work-routine.md` (W8), `docs/superpowers/specs/2026-11-28-routines-and-budget-design.md`.

| Clauses | Gaps when written | Closed by a test | Not tested, with the reason |
|---:|---:|---:|---:|
| 12 | 0 | 12 | 0 |

## Policy
- M1. "Model for background work" is one policy. The self-review, the work routine's triage, and an event routine without a model of its own all take their model from it. Delegation checks and communication reports retain their dedicated Codex model. A routine that runs in the bot's own session (a scheduled routine without a model) keeps the bot's own session and model: that session is never switched, and its work needs the bot's context. (Tests: `background-model.test.ts`, `review.test.ts`, `work-routine.test.ts`, `routines.test.ts`.)
- M2. The account sets one choice per provider (`settings.backgroundModels`, by provider id). A choice is one model id the Host lists for that provider; no choice means automatic. Providers and their models are whatever the Hosts declare: the Relay holds no list of provider names or model names. (Tests: `unattended.test.ts`, `background-model.test.ts`.)
- M3. Each option a view offers carries the estimated cost of a reference run (20,000 input and 1,000 output tokens) from the price table, computed the way the automatic rule compares models; a model without a price row shows no cost and is never chosen automatically. (Tests: `background-model.test.ts`, `review.test.ts`.)
- M4. A bot has one override of its own (`settings.bots[bot].model`) that covers both its review and its triage; no override means the account's setting. A routine's own `model` is untouched and wins over both. (Tests: `unattended.test.ts`, `review.test.ts`, `work-routine.test.ts`.)

## Precedence and refusal
- M5. The model of a run is, in order: the routine's own model, the bot's override, the account's choice for the provider that runs the worker, then the cheapest priced model that provider lists. When the launch policy selects another provider, its model list must come from a session of that provider on the same Host. (Tests: `background-model.test.ts`, `review.test.ts`, `work-routine.test.ts`.)
- M6. When nothing in the list is priced, or the provider lists nothing, the run uses the bot's own model, in its own small sub-session (review or event routine), never in the main session. The run says `fallback`. The cost limit in W32 takes precedence for triage. It skips the check and records the cause. Settings and the routine row explain both outcomes. (Tests: `background-model.test.ts`, `review.test.ts`, `work-routine.test.ts`, `UnattendedSettings.test.tsx`, `routines.spec.ts`.)
- M7. Every background sub-session run records the model it used and why in `modelSource`: `routine`, `bot`, `account`, `automatic` or `fallback`, and the run row shows both. (Tests: `background-model.test.ts`, `review.test.ts`, `work-routine.test.ts`, `RoutinesList.test.tsx`.)
- M8. An explicit routine choice is preserved through launch validation. An incompatible worker model fails without substitution or charge. A bot or account choice that the provider's list does not contain is skipped, the next rule applies, and the run carries the flag `<bot|account> model not listed`; it never fails the start. A choice cannot be judged while the provider's list is unknown, and is then used as given. (Tests: `background-model.test.ts`, `review.test.ts`.)

## State
- M9. State written before this change (settings without `backgroundModels` or a bot `model`, a run without `modelSource`) loads and works unchanged on the in-memory store and on the Cloudflare SQLite store, which also keeps and reloads the new fields. (Tests: `storage-library-state.test.ts`, `unattended.test.ts`.)
- M10. The protocol change is additive: optional fields in the settings, the `set_unattended` patch (null removes a choice), `RoutineRun` and `ChainView`; an older client ignores them. (Tests: `chains.test.ts`, `review.test.ts` in the protocol.)

## Page
- M11. Settings, Assistants, Unattended work has a section "Model for background work" with one row per provider (a select: "Automatic (cheapest priced)" and the Host's models, each with its reference cost), the warning of M6, and a note when a saved choice is no longer listed. (Tests: `UnattendedSettings.test.tsx`, `background-model.spec.ts`.)
- M12. The bot's Routines tab lets the person clear a separate review model without changing the bot setting. It has one "Model for background work" select ("Use the account setting" by default) that covers the review and the triage, the M6 warning on the routine row, and each run row names its model and why, in English and Chinese at 280, 360, 440 px and on a phone. (Tests: `bot-details-panel.spec.ts`, `background-model.spec.ts`, `RoutinesList.test.tsx`.)

| Clause | Test(s) that prove it |
|---|---|
| M1 | `background-model.test.ts`, `review.test.ts`, `work-routine.test.ts`, `routines.test.ts` |
| M2 | `unattended.test.ts`, `background-model.test.ts` |
| M3 | `background-model.test.ts`, `review.test.ts` |
| M4 | `unattended.test.ts`, `review.test.ts`, `work-routine.test.ts` |
| M5 | `background-model.test.ts`, `review.test.ts`, `work-routine.test.ts` |
| M6 | `background-model.test.ts`, `review.test.ts`, `work-routine.test.ts`, `UnattendedSettings.test.tsx`, `routines.spec.ts` |
| M7 | `background-model.test.ts`, `review.test.ts`, `work-routine.test.ts`, `RoutinesList.test.tsx` |
| M8 | `background-model.test.ts`, `review.test.ts` |
| M9 | `storage-library-state.test.ts`, `unattended.test.ts` |
| M10 | `chains.test.ts`, `review.test.ts` |
| M11 | `UnattendedSettings.test.tsx`, `background-model.spec.ts` |
| M12 | `bot-details-panel.spec.ts`, `background-model.spec.ts`, `RoutinesList.test.tsx` |
