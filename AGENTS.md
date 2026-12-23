# Agent Remote Control Collaboration

Write code, comments, and documentation in English. Respond to the user in Chinese.

- Make changes in a dedicated worktree under `.worktrees/`; keep the main checkout available for normal use.
- Keep the Provider SDK, public Remote protocol, Relay state, native adapters, and client renderer as separate boundaries. Native runtime interpretation belongs in adapters.
- The standalone workbench has no account system. Pairing keys are temporary and process-local. Never add hidden dependencies on Borgee services, source paths, workspace packages, or user credentials.
- Keep protocol fixtures, replay behavior, public schemas, and compatibility metadata synchronized with contract changes.
- Task branches never update the compatibility digest of `packages/agent-relay-node/compatibility.json`, the generated index of `docs/superpowers/open-items/` or the legacy token budgets of the stylesheets (`packages/agent-remote-lab/src/ui/legacy-token-budget.json`, a ceiling that only falls): `pnpm compatibility:check` reports a stale digest on a task branch and passes, and fails on `main`, on a detached HEAD and in the release workflows. After merging into `main`, run `pnpm postmerge` there before pushing: it regenerates the digest and the index, lowers the budgets to their counts, commits them alone and checks them. `pnpm release:controller` runs `pnpm compatibility:update` after its version change.
- Ledgers are one file per entry: open items in `docs/superpowers/open-items/` and design clauses per component in `docs/current/agent-remote/components/`. A task edits only the files of the items and components it changes.
- `pnpm arch:check` is blocking and enforces the layer rules of `docs/superpowers/specs/2026-11-18-target-architecture-and-tests.md` section 1.2 against `architecture/modules.json`. Every source file belongs to a module. A violation that cannot be fixed yet is listed in `architecture/exceptions.json` with the migration step (M3 to M14) that removes it; fix, never add, and lower an entry's `max` when you fix one.
- Use per-test and outer process deadlines for every test run. Root test commands already enforce both.
- Test observable behavior rather than source text. Use real transports for changes to protocol, pairing, or reconnect behavior.
- Preserve existing local services and untracked user material. Use configurable free ports for local validation.
- When a change affects the website, Relay or Controller, verify it in this checkout's local instance (`pnpm local up`); follow `.agents/skills/prepare-arc-local/SKILL.md`.
- Keep readable conversation rendering primary; Trace and Replica Inspector support diagnosis.
- Write large files in chunks. Name code by business meaning and keep process history out of comments.
- Do not publish packages, push, or create a remote repository unless the user asks.

## Mandatory release and recovery workflow

Before every deployment or device update, merge all intended changes into `main`, run `pnpm postmerge`, push `main` and verify that the fetched `origin/main` contains the exact release and rollout commits. Never deploy or update from an unmerged branch or a local-only commit. A request for a routine release or update authorizes the assistant to handle the necessary commits, merge, push and remote verification without asking the owner to confirm each step. Escalate only actual risk decisions outside the approved scope.

Follow [independent release control](docs/owner-release.md#start-here) for every Controller release and Relay deployment. **Full isolated acceptance requires both drills to pass.** Use only synthetic data in rehearsals. For a focused rehearsal run just the requested drill and report partial coverage.

- [Offline drill](docs/owner-release.md#isolated-acceptance-drill) — With Node 24 and a POSIX shell, test the release journal and simulated decisions. Stop after recording the test results.
- [Joint process drill](docs/joint-release-drill.md) — With the integrated build, Codex and the pinned 0.3.64 provider, exercise recovery over loopback. Stop after recording both forward and reverse results. Only the Codex adapter reverts. The protected Controller and Relay stay current.

End rehearsals before any live action. ARC may perform [routine website and Relay deployments](docs/owner-release.md#routine-website-and-relay-deployment) autonomously. Reuse the reviewed plan regardless of age after comparing live registrations, the active v2 binding and both configurations. Preserve protections, reconcile differences and verify service and message delivery after the switch. This path needs no external driver, exclusive approval or dual restart evidence.

For a live device rollout, verify the full Host and installation identifiers independently of display names. Require separate evidence from a reviewed driver and independent recovery authority on the intended infrastructure. No production driver ships here.

1. Before the first device change, record the exact source, artifacts, deployed Worker, installations and work in progress. Prove a compatible protected fallback and exercise authorized control and recovery across restart from outside Team and the affected Controllers.
2. For ordinary Controller updates admit all eligible approved installations in parallel and catch up offline installations on reconnect. Assess launcher changes, irreversible migrations and insufficient recovery separately. After each installation verify the live version and full revision, registration, installation, operation, generation, pins, locks, queues and accounting. Resume an existing Codex session, check effective permissions and history, exchange messages both ways and finish a Team task. Require fresh evidence for each installation and again across the entire fleet.
3. On failure or missing evidence, isolate the affected installation and uncertain effects. Recover that installation independently under the approved rollback checks. After interruption read the same journal and reconcile before continuing or reversing. Preserve original work and progress. Undelivered messages, pending acknowledgements and lost reports alone never block upgrade or recovery. Never replay work on silence.
4. Report artifacts, deployment, device state and business recovery separately. Only verified fleet behavior and the completed owner journal close a rollout. Never infer success from a command exit, a release tag, readiness, reconnection or a synthetic drill.

## Test layers

Test what a change touches. Unit and integration tests use mock data; only e2e and local/native tests use a real stack. How to write them: `.agents/skills/write-tests/SKILL.md`.

| Layer | Uses | Runs |
|---|---|---|
| Unit | One module through its public functions; ports replaced by stubs; mock data | Every task: `pnpm test:unit <package> [file]` |
| Contract | Protocol fixtures, public schemas, replay and recordings, compatibility metadata; both ends consume the same fixture; the provider conformance kit (`pnpm test:providers`) | After a contract change, with the producing and consuming unit suites |
| Integration | A few real modules wired through an explicit seam contract, everything outside the seam replaced by fixtures or in-memory stores; never the whole stack | After a change on that seam; `pnpm verify:changed` builds and type-checks the changed packages and their dependents, then runs each changed module's tests and the seam suites the module names in `architecture/modules.json` (`pnpm test:changed`) |
| Component (browser) | Fixture pages of the Workbench in a real browser on builder states; no Relay, no Controller (`packages/agent-remote-lab/e2e/components`, and the `e2e/*.browser.ts` files) | After a layout or component change, and at the end of a step: `pnpm test:components`, `pnpm test:preview-browser` |
| E2E flows | The real client in a browser against a real Relay and a Controller with a scripted provider (`packages/agent-e2e/flows`); the main flows and cases found by `pnpm local` | End of a step, before a merge or release: `pnpm test:e2e:flows`, and again with `E2E_BROWSER=webkit`. It is the only e2e tier: the older Relay-backed Playwright specs were moved down or deleted with a mutation check (`docs/superpowers/specs/2026-11-21-e2e-convergence-mapping.md`) |
| Local/native | Real CLIs, models and terminals on this machine | By hand or nightly: `pnpm test:local`, `pnpm test:claude`, `pnpm test:opencode:native`, `pnpm test:native:browser` (the page against a real Codex or DSH runtime), and each CLI's assumption check, `pnpm test:native:<cli>` |

Run `pnpm task:start` at the start of a task so `pnpm verify:changed` compares with that commit. Run the full `pnpm verify` at the end of a step and before a merge. A release runs `pnpm gate:release`, which always runs `pnpm verify` and adds the component, preview, e2e and smoke tiers that what changed since the selected release base (normally the newer by commit date of the latest Controller and Relay deployment tags) calls for (`--plan` shows them, `--full` forces all); `pnpm release:controller <version> --summary ...` cuts the release (`docs/controller-npm-release.md`).

Daily unit, contract and integration timings are diagnostic. Review counts over 300 ms and 1 s, recurring cases and their impact together during periodic reviews. Never retry, fail a merge or release, or request individual fixes based on these timings. Keep functional assertions, per-test and process deadlines, and dedicated performance checks. See the write-tests skill for the local timing history.
