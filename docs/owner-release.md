# Independent release control v1

The owner runs this CLI on a separate POSIX management machine with Node 24,
durable local storage and an independent console. Keep the CLI, runtime, reviewed
driver and authorized recovery materials available through a target restart.
Never start it as a Team task or from the Controller being updated. The CLI
uses no workspace dependencies, Relay session, account, network or notification
service. The owner driver is the trust boundary for executing and verifying
target operations. The supplied drivers are for isolated rehearsals only. Keep rollout
paused until a reviewed driver and independent recovery path pass the drill
against the intended infrastructure. Publication or Worker deployment alone
cannot close a release.

## Start here

**Full isolated acceptance requires both drills to pass.** Use synthetic data
only. For a focused check, run the requested drill and report partial coverage.
If prerequisites are missing or a check fails, record the blocker and leave
acceptance open.

1. [Offline drill](#isolated-acceptance-drill) — Use a POSIX shell and Node 24
   to test the release journal, simulated failures and reversal decisions.
   No network, login or dependency installation is needed. Stop this drill
   after recording the release, state, review and process test results.
2. [Joint process drill](joint-release-drill.md) — Use the integrated checkout
   with frozen dependencies, Node 24, OpenSSL, Codex 0.179.0 and a clean,
   independently built 0.3.64 tree. Follow the linked build and temporary
   home instructions. Stop after recording both loopback scenarios, forward
   recovery and compatible reversal. Only the Codex adapter reverts to 0.3.64
   with a retained read-only handle. The protected Controller and Relay stay
   current. Worker reversal and prior write access remain unverified.

End the rehearsal with the results and outstanding live blockers. Skip live
commands, publication, deployment and tagging. Even the default gate planner
fetches remote tags. Live rollout requires separate authorization and evidence
from the intended infrastructure. Match the full Host and installation
identifiers against the approved inventory. Display names and machine names
cannot establish either identity.

### Before any live change

1. Confirm owner authorization for the exact scope. Keep the release operator,
   journal and recovery channel outside the fleet. Record UTC time, release ID,
   approved source and candidate commits, gate receipts, Controller versions,
   manifest and artifact hashes as available, current Worker ID, bindings,
   assets, recovery build and the full reviewed inventory. Update the record
   with the actual release commit after the version bump and before push.
   Include offline registrations and alternate consumers. Select a low-impact
   leaf first. Capture the checks below before changing anything.
2. Follow [Team maintenance](team-maintenance.md) for writer isolation, the
   first protected transition and cross-version checks. Round-trip representative
   saved state between forward and protected recovery builds across restart.
   Verify schema, registration bindings, holds, pins, permissions, history,
   queue IDs and both ledgers survive. A previous tag or Worker ID alone
   proves no compatibility. Keep a protected recovery build available even
   for the first transition from an incompatible legacy build.
3. On an isolated equivalent target exercise the actual reviewed driver.
   Restart the target and operator, prove authorized management still works,
   lose normal management configuration and prove unauthorized repair fails.
   Recover through the separately provisioned owner console, recheck identity,
   control and business behavior, then test compatible reversal. Retain the
   authenticated evidence privately. Require fresh per-target preflight too.
   [Local approval and review](team-owner-review.md) depend on installed
   capabilities. A review summary cannot authorize a write. The old daemon
   cannot use a signing feature from the candidate to approve installing it.
4. Only with these gates satisfied use the [artifact and deployment procedure](controller-npm-release.md)
   within the authorized scope. Reconcile any partial external step against
   actual Git, artifact and Worker state before retrying. Keep its progress
   file separate from the owner journal. Freeze the exact published target
   and ordered inventory before initializing the Host rollout. Do not launch
   parallel UI updates or issue manual writes alongside the driver.

### Relay and website only on an already protected Worker

Use the independent operator above. Keep the approved management checkout
separate from the clean target and recovery trees. The management checkout
can serve successive target revisions, including revisions predating this
adapter. Review the tooling against each target. The ordinary CLI does not
detect an existing live v2 binding from a post-transition Git tag. Running
it without a plan can remove that binding.

A reviewed owner driver can import `checkRelayReview` and
`runReviewedRelayDeploy` from `scripts/lib/reviewed-relay-deploy.mjs`.
The latter calls the same `runRelayDeploy` as `pnpm deploy:relay`, including
confirmation, builds, readiness and Relay tag. It uses no Controller version,
release checkpoint or Host journal. Do not run a second deploy command.

1. Supply an independently approved object containing full Git SHA-1 strings
   `targetCommit` and `recoveryCommit`, the single active Worker version UUID
   `workerVersion`, and lowercase SHA-256 strings `planSHA256` (exact UTF-8
   plan file including whitespace) and `bindingSHA256` (live v2 binding text
   without a trailing newline). Refresh and review the complete inventory,
   including alternate and offline writers, before approving each plan.
2. Provide the command ports used by `scripts/release-controller.mjs` as a
   plain object `ctx` rooted at the forward checkout with absolute
   `teamDrainPlan`, isolated progress storage, private command output and
   authenticated operator confirmation. Pin the account, origin, tools,
   build inputs and environment. Keep plan contents and Wrangler arguments
   private. Provide separate `read` and `readText` ports rooted at recovery.
   Use `checkRelayReview(ctx, recovery, approval)` offline on both trusted
   builds. It returns only writer count and config.
3. Under independent exclusion call
   `await runReviewedRelayDeploy(ctx, recovery, approval, reserve)`.
   The synchronous owner port `reserve({review, attemptId})` runs immediately
   before Wrangler writes. Recheck live identity, assets, storage bindings,
   holds, full inventory, approved build hashes, active version and recovery
   access under the lock. Refuse drift or an unresolved prior operation.
   Durably reserve one dispatch in the external journal before returning
   the following fields from verified facts. Never echo inputs as proof.

```js
{
  attemptId, targetCommit, recoveryCommit, planSHA256,
  active: [{ version, percentage: 100, bindingSHA256 }],
  exclusive: true, inventoryVerified: true, recoveryVerified: true, reserved: true
}
```

The adapter checks agreement and freshness of the attempt identifier.
Only the independent driver can authenticate evidence, serialize operations
and prevent replay. No production driver is bundled. Retain exclusion through
readback of the tag, current Worker and binding, fresh diagnostics, public
assets and views, original connection, acknowledged messages and preserved
maintenance state. Reconcile any interruption before retrying. Use only the
approved protected recovery build for reversal.

### Evidence for each installation

Use fresh independent owner reads before dispatch and after reconnect. Keep
redacted evidence by release, installation, operation, attempt and UTC time.
Keep original identifiers in private records. Exclude credentials and content.

- Compare the maintenance GET and local owner observations described in
  [protected handoff](team-maintenance.md#protected-handoff). Match full Host
  and installation, online version and full revision, expected generation,
  pin and completed update receipt to the exact operation. Require open phase,
  no pending update, fence, unexpected seat hold or stale writer lock.
  Preserve unrelated prior restrictions. Use the appropriate first-drain or
  later open-pin path. Never force a release to clear a mismatch.
- Compare queued, dispatched, acknowledged and archived IDs, sequences,
  receipts, terminal outcomes, usage and balances against the previous read.
  Account for new work and legitimate progress. Reject dropped IDs, duplicate
  effects, regressions or unexplained charges. Preserve and isolate disputed
  effects separately from pending delivery. Never bypass a server guard.
- On approved isolated data reopen the same pre-upgrade Codex session.
  Verify session identity, earlier history and effective workspace, sandbox
  and approval policy with an allowed operation and a harmless restricted
  request that still asks or refuses. Send a fresh unique marker, receive
  its reply and reopen to verify both persisted exactly once. Exchange a
  return message from the other side and check receipt. Assign a fresh Team
  task, verify claim, execution, terminal result and acknowledgement on both
  sides, and reconcile its accounting. Keep probe IDs across interruptions.
  Read back an uncertain probe before doing anything else.
- Require all checks on the canary before the next command. Repeat for each
  single-installation batch. The last resume also runs final automatically.
  Reread the entire inventory and repeat business checks across the fleet.
  Offline, omitted or substituted registrations leave acceptance incomplete.

## Operator workflow

Set `private` to an absolute owner-only directory path (mode 0700) and
`plan` to the approved JSON path. Run individual commands from the pinned
checkout root. For a new authorized rollout only, create one private directory per release under a trusted owner-controlled
parent. Keep it outside the checkout and on a local filesystem supporting SQLite
locking. Install the reviewed, self-contained executable as `driver` in that
directory. Use a dedicated OS account, protect all ancestor paths, pin tools
and keep credentials in the owner's independent keystore. Never let a release
plan select an executable. Provision a separate recovery authority before
admission. Loss of target configuration must never grant access.

```sh
node scripts/owner-release.mjs init "$private" "$plan"
```

For existing journals start with these read-only commands.

```sh
node scripts/owner-release.mjs status "$private"
node scripts/owner-release.mjs events "$private" 0
```

For a single approved action, substitute one of `resume`, `stop`, `recover` or
`rollback` for ACTION in `node scripts/owner-release.mjs ACTION "$private"`.

Choose the command for the observed state. Init creates one immutable plan and
driver SHA-256 pin in release.sqlite. It refuses replacement. The JSON plan has
a unique releaseId (1–80 ASCII letters, digits, underscore or hyphen), targetCommit
(full lowercase Git SHA-1) and ordered nonempty hosts. Each row has host and
installation (unique lowercase SHA-256 registration digests), generation
(positive safe integer for this maintenance operation) and a distinct
baselineCommit (full Git SHA-1). Bind the original inventory in the driver's
independent reviewed configuration. Refuse overlapping releases at the target.

Resume authorizes at most one host. The first is the canary. Read status and
explicitly resume for each subsequent host. A successful command may leave
the release paused or stopped. Only complete means the final business gate
passed. Failed stages preserve the cursor. Status and stop work without the
driver. Each accepted command and each dispatch commits before external work.
A running record after a crash requires stop before another attempt. Stop
invalidates late receipts and future dispatches. An already committed dispatch
can still take effect. Check that the old writer has quiesced before repair.
Recover invokes only the independent owner repair path for the current host
and leaves rollout stopped. Resume reconciles any uncertain host change.
Rollback permanently switches to reverse order, one touched host per command,
with a fresh compatibility check and restored business checks. Resume continues
that direction. Never roll back to a build unable to interpret live holds,
session permissions, queued work or the current data format.

### Restart and failure decisions

On restart read `status` and `events` first, match the release, driver,
cursor (zero-based), stage, direction, attempt and pending operation against
external records. On journal loss or mismatch freeze changes and reconcile
from independent records. Never initialize a replacement to bypass a failure.

| Observation | Owner action |
| --- | --- |
| Unexpected failure or interrupted `running` | Issue `stop` on the open journal, preserve the last failed event, isolate the affected writers and prove quiescence outside the Controller. No further Hosts. |
| Management lost | Use the independent console and `recover` for the current Host. Missing authority means stay stopped. A successful repair ends `stopped`. Recheck control and registration after restart. |
| `uncertain` | Review the original operation independently. An authorized `resume` includes reconciliation and can continue writing immediately. Applied skips the write, proven absence allows retry. Unknown or partial stays isolated. |
| Business check failed | Repair independently. Explicitly `resume` to retry the failed check on the same installation. With another Host pending, success leaves `paused`. Review evidence and explicitly `resume` again to admit the next Host. Never loop on exit zero. |
| Reversal required | After a maintenance attempt, finish any recovery, prove compatibility and authorize `rollback`. Verify each restored Host before another reverse step. Recheck fleet state independently at `rolledBack`. This journal does not restore a Worker deployment. |
| `complete` or `rolledBack` | Closed journal. Read missing events only. A later intervention needs separate authorization and a fresh reviewed plan. |

Record four separate outcomes with evidence, outstanding risks and next owner
action. Identify the exact GitHub assets and npm publication separately, the
deployed Worker and readiness, installed/verified/total registrations with
exceptions, and the business results plus journal status. Mark unknowns
explicitly. A reversal closes the attempted change as rolled back.

### Joint rehearsals and live evidence

Use the [joint process drill](joint-release-drill.md) to exercise the owner
journal together with the [persistent owner key](owner-key.md), maintenance,
authenticated business observation and a compatible provider rollback.

For additional diagnostics, use [Loopback acceptance](maintenance-rollout.md#loopback-acceptance)
for two installations and [Isolated reproduction](codex-business-gate.md#isolated-reproduction)
for historical three-tree continuity and rollback. These optional exercises
have their own prerequisites. Record their results separately. Neither can
replace the joint process drill or authorize live changes.

- The two-Controller loopback drill in `docs/maintenance-rollout.md`
  (bde1c8432) exercises HTTP, WebSocket and reconnect. A failed business
  probe kept installation counts at [1, 0]. Passing the retry still required
  explicit resume for [1, 1]. Installer, launcher acknowledgement, preflight,
  progress and probes were simulated. The original 0.3.65 Relay can leave an
  older open pin fenced even after installation. Check the live build.
- The isolated 0.3.64 → 0.3.65 → 0.3.64 exercise in
  `docs/codex-business-gate.md` (f9667f26e) used scripted replies. HTTP 200
  coexisted with cold attach failures using only a native ID. A retained
  read-only handle worked in the tested rollback. It cannot establish prior
  write access. Require a cold attach with the retained handle and independent
  proof of actual sandbox, approval and network restrictions. Unapproved
  permission loss or expansion stops rollout.
- These companion revisions may be absent in an older checkout. Review their
  exact code and evidence before relying on those capabilities. Neither drill
  supplies a production driver, authenticated live observations or permission
  to expand. Keep production paused.

## Executable contract

The CLI invokes the pinned executable directly in its private directory with
only PATH=/usr/bin:/bin, one JSON object on stdin and one JSON receipt on stdout.
The deadline is 60 seconds and the output limit is 64 KiB. Use bounded calls,
no detached writers and no secret output. For lengthy operations use an
independently supervised service and report uncertainty until reconciled.
Each request contains version 1, releaseId, targetCommit, host, installation,
generation, baselineCommit, stage, operationId and attemptId. Echo every field,
including pendingOperationId on reconcile. The operation ID stays stable
through retries. Each accepted execution command gets a fresh attempt ID.
Bind every observation to that attempt and re-read current facts. Never cache
admission checks. The driver must fence stale generations and serialize writes
per installation, including across separate journals. Verify target authority,
identity, live generation and the applicable guards again at mutation time.

Return exit zero with failureReason null on success or a bounded lowercase
hyphenated error code on refusal. Supply evidence as a map of check names to
lowercase SHA-256 digests of separately retained, verified reports. The CLI
checks shape, binding and presence. The driver must authenticate reports and
verify their contents. Neither a digest nor a health status authenticates a
business result. Transport errors, changed or missing executables, malformed
or mismatched responses and missing proof stop progression.

| Stage | Required evidence and action |
| --- | --- |
| preflight | baselineCompatible, managementAfterRestart, recoveryAfterRestart. Exercise authorized management and independent recovery following restart before any hold. |
| maintain | updated, binding, open. Perform the guarded single-host transition. Verify the intended revision and installation with no unintended hold. |
| verify | binding, open, queuePreserved, accounting, codexResume, permissions, messages, teamTask, history. Exercise existing sessions and real business behavior on approved isolated data. |
| final | All verify checks plus fleet over the entire reviewed inventory. |
| recover | ownerAuthorized, managementAfterRestart, recoveryAfterRestart, reconciled. Restore the management path idempotently without changing release direction or replaying work. |
| reconcile | ownerAuthorized, quiescent, observedState. Check the exact pending operation. Return outcome applied only for a verified complete effect or absent only for proven absence with no possible late write. Keep partial or unknown effects isolated. |
| compatible | ownerAuthorized, baselineCompatible, quiescent. Check current state against the protected baseline. |
| rollback | baselineRestored, binding, open. Restore the compatible baseline or verify it is already in place. |
| restored | All verify checks against the baseline. |

## Delivery independence

Preserve original delivery, task, operation and queue IDs and their progress.
Undelivered notifications, pending acknowledgements and failed reports alone
must never prevent an upgrade or repair. Quarantine uncertain business effects
without replay. Verify queue preservation and isolation separately from new
business probes. Failed probes still stop expansion.

The history doubles as a durable notification outbox. A separate notifier
reads events as NDJSON from an inclusive zero-based offset, deduplicates by
releaseId and offset and persists its own next offset after delivery. Retry
delivery independently. No command waits for a subscriber. Losing the last
report never requires repeating a release command. Query status and read the
missing events after restart. Only forward reviewed, redacted summaries.

## Isolated acceptance drill

Run from the checkout root in a POSIX shell with Node 24. When Node 26
is the default, select an installed Node 24 in this shell first. With nvm
use the following commands. If installed elsewhere, prepend the directory
containing that Node 24 executable to PATH instead. Keep the same shell
for builds and drills, including subprocesses launched through env.

```sh
export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
. "$NVM_DIR/nvm.sh" --no-use
nvm use 24
node --version
```

Check the actual
arguments first. On macOS use the system `timeout` when available. It may
lack `--version`. If only `gtimeout` is installed, substitute it for
`timeout` throughout. Stop if either check fails. Keep both deadlines.

```sh
node -e 'process.exit(process.versions.node.split(".")[0] === "24" ? 0 : 1)'
timeout 5 node --test --test-timeout=1000 --test-name-pattern='rollback refuses' scripts/lib/owner-release.test.mjs
```

The second command also runs the focused rollback rehearsal. Require one
passing test covering refusal of an incompatible baseline, reverse order
and restored behavior. It is included again in the state suite below.

```sh
timeout 15 node --test --test-timeout=1000 scripts/lib/release-controller.test.mjs
timeout 20 node --test --test-timeout=1000 scripts/lib/owner-release.test.mjs scripts/team-owner-review.test.mjs
timeout 25 node --test --test-timeout=20000 scripts/owner-release-drill.mjs
```

Require all three commands to exit zero with no failures or skips. Expect
23 release tests, six state tests, fifteen owner review tests and one process
drill at this revision. The drill
uses a temporary directory and two synthetic installations. Missing management
blocked admission. SIGKILL after the first write left a durable running record.
Stop and an unsuccessful resume retained the first host. Missing independent
authority denied repair. Restoring that authority permitted offline repair.
Reconciliation skipped the already applied write. The second host ran on a
separate command. Both installations recorded exactly one write. A fresh
reader recovered completion and the last event after discarded stdout with
no subscriber. Unit tests separately exercised incompatible and successful
reverse transitions. This does not establish live authorization, real data
compatibility or recovery of any production release.
