# Independent release control v1

The owner runs this CLI on a separate POSIX management machine with Node 24,
durable local storage and an independent console. Keep the CLI, runtime, reviewed
driver and authorized recovery materials available through a target restart.
Never start it as a Team task or from the Controller being updated. The CLI
uses no workspace dependencies, Relay session, account, network or notification
service. The owner driver is the trust boundary for executing and verifying
target operations. This contract ships with a synthetic drill only. Keep rollout
paused until a reviewed driver and independent recovery path pass the drill
against the intended infrastructure. Publication or Worker deployment alone
cannot close a release.

## Operator workflow

Create one private directory per release under a trusted owner-controlled
parent. Keep it outside the checkout and on a local filesystem supporting SQLite
locking. Install the reviewed, self-contained executable as `driver` in that
directory. Use a dedicated OS account, protect all ancestor paths, pin tools
and keep credentials in the owner's independent keystore. Never let a release
plan select an executable. Provision a separate recovery authority before
admission. Loss of target configuration must never grant access.

```sh
node scripts/owner-release.mjs init "$private" "$plan"
node scripts/owner-release.mjs status "$private"
node scripts/owner-release.mjs resume "$private"
node scripts/owner-release.mjs stop "$private"
node scripts/owner-release.mjs recover "$private"
node scripts/owner-release.mjs rollback "$private"
node scripts/owner-release.mjs events "$private" 0
```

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

```sh
timeout 20 node --test --test-timeout=1000 scripts/lib/owner-release.test.mjs
timeout 25 node --test --test-timeout=20000 scripts/owner-release-drill.mjs
```

On Node 24.22.2 all six state tests and the process drill passed. The drill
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
