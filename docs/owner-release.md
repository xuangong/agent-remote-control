# Independent release control v1

For device operations the owner runs this CLI on a separate POSIX management machine with Node 24,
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

### Source required for every deployment and device update

For a requested routine release or update, the assistant owns commits, merge,
push and remote verification. No separate manual commit confirmation is needed.
Ask the owner only when a real risk requires a decision, such as a launcher
transition or an irreversible migration. Preserve all installation approvals
and isolate uncertain operations without replay.

Merge all intended runtime and operator changes into `main`. Follow the
[merge procedure](../README.md#merging-into-main), including `pnpm postmerge`
and an authorized ordinary push. Before deployment or updating any device,
fetch the remote branch and verify each approved source commit, including the
release commit after any version bump and the independent executor revision.

```sh
git fetch origin main
git merge-base --is-ancestor "$approved_commit" origin/main
```

Record the remote tip and the commits checked. Require a successful ancestry
check for each. A local commit, a tag or a temporary gate branch alone cannot
authorize deployment or updates. Keep the published artifact tied to its exact
approved commit even when the operator tooling has advanced.

### Routine website and Relay deployment

After the source checks above, ARC can run a requested routine switch directly.
No external driver, exclusive sign-off or separate control and recovery attestations
across restart are required for this path. Device operations remain separate.

1. Check the deployment history, current version and pending operations. Reconcile an
   uncertain result before another write. Keep a compatible protected recovery build
   and check saved state and holds across restart in both directions.
2. Automatically compare all live registrations, including offline Hosts, against the
   reviewed scope. Check installation matches through the active v2 guard and owner
   maintenance reads. Compare holds, generations and pins. Account for build and
   connectivity changes separately from identity changes.
3. Compare the live Worker, origin, storage profile and exact v2 binding against
   both builds. Run [the offline checks](team-maintenance.md#offline-deployment-preflight)
   on each. Reuse a matching plan regardless of its date without another inventory
   approval. Investigate actual drift and isolate its effects before proceeding.
   Preserve all protections. Never deploy with a missing or empty binding.
4. Run `pnpm deploy:relay --team-drain-plan FILE --yes`. Verify the active version,
   tag, live binding, health, public assets, fresh Relay diagnostics, original
   connections, maintenance state and acknowledged message delivery. Record
   unresolved outcomes and never repeat a deployment on silence.

### Before any device change

1. Confirm owner authorization for the exact scope. Keep the release operator,
   journal and recovery channel outside the fleet. Record UTC time, release ID,
   approved source and candidate commits, gate receipts, Controller versions,
   manifest and artifact hashes as available, current Worker ID, bindings,
   assets, recovery build and the full reviewed inventory. Update the record
   with the actual release commit after the version bump and before push.
   Include offline registrations and alternate consumers. Capture the checks below before changing anything.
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
   authenticated evidence privately. Require fresh preflight for each target.
   [Local approval and review](team-owner-review.md) depend on installed
   capabilities. A review summary cannot authorize a write. The old daemon
   cannot use a signing feature from the candidate to approve installing it.
4. Only with these gates satisfied use the [artifact and deployment procedure](controller-npm-release.md)
   within the authorized scope. Reconcile any partial external step against
   actual Git, artifact and Worker state before retrying. Keep its progress
   file separate from the owner journal. Freeze the exact published target
   and ordered inventory before initializing the Host rollout. Do not launch
   parallel UI updates or issue manual writes alongside the driver.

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
- Each eligible installation proceeds independently. Final acceptance waits
  for every installation to pass verification and for a fresh inventory check.
  Offline, omitted or substituted registrations leave acceptance incomplete.

## Ordinary Controller updates

For a new ordinary plan, omit `risk`. One authorized `resume` starts every
pending installation concurrently. No first machine or manual batch boundary
is required. The approved inventory stays fixed. Every installation still
needs fresh management, recovery and compatibility evidence. A missing
recovery path blocks that installation. Never infer launcher readiness from
the Controller version. Check the running supervisor, fallback package,
restart path and [first upgrade limitations](controller-updates.md#automatic-startup-recovery).

The driver must support simultaneous requests, keeping active attempts, probes
and evidence separate by installation. Check the plan and risk assessment
against independent owner configuration before admitting work. If the release
changes the launcher itself, migrates data irreversibly or requires an exception
for insufficient recovery, review that risk separately. Set the top-level
`risk` to `launcher`, `irreversible-migration` or `insufficient-recovery` for
guarded execution. An exception never waives recovery or compatibility checks.
Previously initialized single-cursor journals retain their original behavior.

Ordinary status lists `installations` in inventory order. Events include the
zero-based cursor. A bound `offline` preflight leaves the installation pending.
Keep the independent executor running. Every 15 seconds it requests a new
preflight for that installation, rechecking registration and authority on
return. The release shows `waiting` once only offline work remains active.
After executor loss inspect the journal, stop the old attempt, establish
quiescence and resume. Only preflight polls automatically. A lost write
receipt keeps its original operation uncertain until reconciliation.

Use `node scripts/owner-release.mjs ACTION "$private" INDEX` to resume a failed
installation, recover its management path or explicitly roll it back. Recover
and rollback require a single index. A confirmed `business-failed` verification
automatically requests the failed installation's compatibility check. Only
signed approval, quiescence and baseline compatibility allow rollback, followed
by restored business checks. A missing receipt remains isolated. Peers keep
their results and continue. A rolled-back installation leaves the release
failed. A global `stop` fences all pending attempts. Only `complete` means the
fleet check passed. Review every row even when the summary still says running.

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

### Guarded plans and existing single-cursor journals

In this mode resume authorizes at most one host. Read status and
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

### Guarded restart and failure decisions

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
including pendingOperationId on reconcile and `independent: true` for ordinary
parallel journals. Match the row's attemptId and activeOperation with its
request in history. Other installations may append events concurrently. The operation ID stays stable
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
business probes. Failed probes block acceptance for the affected installation.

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
timeout 10 node --test --test-timeout=1000 scripts/lib/owner-fleet.test.mjs scripts/lib/maintenance-rollout.test.mjs
timeout 36 node --test --test-timeout=32000 scripts/owner-fleet-drill.mjs
```

Require all commands to exit zero with no failures or skips. The ordinary
process drill holds the first two updates at a barrier until both arrive,
reverses one failed installation and admits a third after an offline check.
The guarded process drill uses a temporary directory and two synthetic installations. Missing management
blocked admission. SIGKILL after the first write left a durable running record.
Stop and an unsuccessful resume retained the first host. Missing independent
authority denied repair. Restoring that authority permitted offline repair.
Reconciliation skipped the already applied write. The second host ran on a
separate command. Both installations recorded exactly one write. A fresh
reader recovered completion and the last event after discarded stdout with
no subscriber. Unit tests separately exercised incompatible and successful
reverse transitions. This does not establish live authorization, real data
compatibility or recovery of any production release.
