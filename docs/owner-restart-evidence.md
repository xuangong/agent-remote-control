# Independent owner evidence for release control v1

Bundle [the verifier](../scripts/lib/owner-restart-evidence.mjs) into the trusted [owner driver](owner-release.md).
Keep the executable, active-attempt store, trusted public keys, boot observations and archive outside the target.
Do not consume inputs from Team to establish any of these. No resolver, launcher mutation, keystore or live deployment is supplied here.

## Before repair

Use the driver's own reviewed plan, exclusive installation lease and durable current-attempt record.
The operator authenticates the owner outside the affected Controller and Relay.
For a recover request call `repairApproval(request, report, ports)` before any repair.
Require success, then verify the lease and authority again at the write boundary.
Persist intent and reconcile uncertain side effects by their original IDs. The verifier has no replay database.
Only the driver can serialize attempts, reject a stopped attempt and enforce one mutation.
A valid local command signature cannot establish release authority.

## After restart

Call `ownerEvidence(request, reports, ports)`. Match receipts to the exact request including any
pendingOperationId. Require separate reports for protected management after restart and independent
recovery after restart on preflight and recover. Recover also requires the original owner authorization.
Reconcile and compatible only collect owner authorization here. Combine the returned evidence with
independently checked remaining stage facts. Never forward a partial receipt as success.
A missing, stale, invalid or unretained report returns no evidence. A late repair does not authorize a retry.

The ports are trusted dependencies of the pinned driver.

- `active()` provides a fresh private snapshot of the complete v1 request under `request`, attempt start
  in epoch milliseconds under `startedAt` and, for restart checks, distinct `previousBoot` and
  `currentBoot` identifiers of 8–128 letters, digits, underscores or hyphens. Use authoritative
  incarnation IDs. A process ID alone is insufficient. Always check the current installation and lease.
- `publicKeys` maps the required reports to separately pinned Ed25519 public KeyObjects. Use existing
  independent authorities. Do not provision real keys in a maintenance session.
- `now()` returns trusted epoch milliseconds. Reject reports older than the attempt, dated in the future
  or 120 seconds old. Recheck the active attempt and report freshness after persistence.
- `retain(sha256, bytes)` durably saves the verified report body by digest and returns its exact
  readback. Use an immutable private store with bounded I/O. Keep signatures transient.

The report consists of `at`, `body` and a detached binary `signature` over the exact UTF-8
JSON.stringify(body) bytes. Preserve object order during transport. Body fields are
`domain` equal to `arc-release-owner-v1`, the full `request`, `role`, epoch milliseconds `at`
matching the envelope, and `result`. Both restart reports also bind previousBoot and currentBoot.
Use the following outcomes only after the corresponding independent checks.

| Role | Result | Required observation |
| --- | --- | --- |
| ownerAuthorized | owner-approved-attempt | Explicit owner consent for the bound attempt |
| managementAfterRestart | protected-management-confirmed | Actual protected operation succeeds on the restarted installation |
| recoveryAfterRestart | independent-repair-confirmed | Out-of-band access works independently of the managed service and the repair survives restart |

## Isolated drill

Build the Controller and its dependencies first. Use Node 24 on an isolated fixture host. See [the cross-platform commands](owner-key.md#native-rehearsal).

```sh
timeout 15 node --test --test-timeout=1000 scripts/lib/owner-restart-evidence.test.mjs
timeout 55 node --test --test-timeout=45000 scripts/owner-restart-drill.mjs
```

The drill starts four real managed Controller processes in succession using a temporary home,
a loopback registration fixture and a synthetic Codex executable. The temporary public key rotates across one restart. The file
is deliberately lost. A distinct in-memory authority approves repair while the daemon is stopped.
The fixture uses process IDs to distinguish its short-lived boots. It uses the local management client
with a test signer, without prompting a person. The fixture archive is deleted at teardown.
The test intentionally withholds reconciliation and expects the release to remain failed.
This does not establish production authority, durability of any OS login manager, platform coverage,
or readiness of an actual business workflow. Keep rollout paused.

## Independent Linux update supervisor

Use these library entry points inside an independently installed, reviewed supervisor. They do not enroll an
installation, grant authority, change trust, operate power or stop a daemon. Keep production paused without
an approved authority implementation and a successful equivalent Linux rehearsal. The legacy case is limited
to the single-installation plan in [Team maintenance](team-maintenance.md).

### Protected channel

Start `ownerGateway(directory, authority)` from `scripts/lib/owner-gateway.mjs` under the protected account.
Use a canonical private directory (0700) on persistent local storage, separate from Controller state.
Keep its intent files across boots. The socket is `observer.sock` (0600). Provision trust independently.
The gateway rejects an occupied path. Never unlink a socket to take over a running gateway.
Every request uses a fresh Unix HTTP connection, nonce echo, a 2 s deadline and a 64 KiB payload limit.
The driver limits each transaction to 30 s. The supervisor supplies the following ports over its own
authenticated management path. No client-provided URL, credential, private key or shell command is accepted.

* `snapshot()` returns `{ active, revoked, now }`. Use a durable exclusive lease per physical machine and
  installation, revocation across restarts, and a trusted monotonic epoch clock in milliseconds. Bind
  `active` exactly to `{ request, configDigest, previousBoot, currentBoot, startedAt, expiresAt, exclusive: true }`.
  Persist the old boot before shutdown. Independently measure both boots. Revoke on loss of control.
* `reports(active)` returns the role-keyed signed reports with base64 signatures. `read(active, host)`
  returns the independent installation inventory including live identity, connection, holds and progress.
  `retain(active, digest, bytes)` archives approved bodies immutably. `archived(active, digest)` returns original
  bytes. Authorize the content and provenance before accepting an archive write.
* `claim(active, id, bytes)` atomically creates the global installation/generation reservation exactly once.
  `intent(active, id)` reads its durable bytes. `signOnce(active, intent, bytes)` returns a raw Ed25519 signature.
  `dispatchOnce(active, intent, approval)` sends only the signed approval for the selected Host to the fixed
  owner recover-team endpoint and returns the Relay status and operationId. Pin the protected Relay, disable
  redirects and retries. Enforce each transition at most once in the authority, including across replicas
  and crashes. At each mutation atomically check the current lease, pinned configuration, witnesses, enrolled
  machine, archived evidence and approved action. Independently verify the exact payload and signature.
  Missing, expired, revoked, repeated or ambiguous transitions must fail closed.

### Read-only check before Linux shutdown

Run the pinned supervisor on the still-running Linux installation, under independent root control.
Use a private observation directory as above and a SHA-256 obtained from the reviewed operator plan.
Never derive the trusted pin from the input at runtime.

```sh
timeout 35 node scripts/check-before-shutdown.mjs "$directory" "$approvedPin" < "$reviewedConfig"
```

The UTF-8 JSON config (at most 65536 bytes) contains `anchors.retained` (the approved independent
archive time witness's base64 Ed25519 SPKI) and `request`. Set the request domain to
`arc-before-shutdown-v1`. Bind machine, host and installation (lowercase SHA-256), generation,
pendingOperationId, fresh attemptId, serviceUid and writers (launcher, controller, children and
groups, without linux). Use the reviewed physical mapping and the original pending ID.
The independent operator must already have performed these steps outside the target service.

1. Establish an exclusive, unrevoked observation with this exact request and configDigest, currentBoot
   equal to the live kernel boot ID, and a trusted positive epoch-ms interval of at most 120 seconds.
2. Independently collect linux with `measureLinuxWriters(request.writers, request.serviceUid)` and
   immutably retain UTF-8 JSON.stringify({ request, linux }) by its SHA-256 (captureDigest).
3. After durable storage, obtain an externally signed time receipt. Its body is
   `{ domain: 'arc-shutdown-retained-v1', captureDigest, at }`, with trusted epoch milliseconds at
   retention within this observation. Sign the UTF-8 JSON.stringify(body) bytes. Expose
   `{ retained: { body, signature } }` through GET /v1/reports with canonical base64 signature.
   Retain JSON.stringify({ body, signature }) by its SHA-256 too. Preserve JSON field order.
   Both archives must be readable via GET /v1/archive/<digest> under the same observation.

The reader uses GET only. It compares live measurements twice, rechecks the active observation and
returns only the two digests on success. Any refusal exits nonzero. It does not create an observation,
write an archive, issue a timestamp, authorize shutdown or change recovery admission. The ordinary
post-restart reports and the existing seal/dispatch lease cannot substitute for this external service.
Before shutdown the operator must independently confirm custody, clock provenance, complete writer
coverage and the physical mapping. Retain the original capture for both subsequent signed requests.

### Sequence

1. For the ordinary journal use `journalPreflight(bytes, pin, request, observationPorts(directory))` from
   `owner-preflight.mjs` and `owner-observation.mjs`. Pin the SHA-256 of the reviewed JSON bytes containing
   version 1, plan (releaseId, targetCommit, hosts) and anchors (role to base64 Ed25519 SPKI). Include
   baselineCompatible, managementAfterRestart, recoveryAfterRestart and for recover also ownerAuthorized.
   Retain the full request including independent when present. The reader never repairs or emits reconciled.
2. For legacy isolation use `scripts/lib/independent-update.mjs`. Provision separate reviewed JSON bytes
   for each action with action, request and anchors. Pin them outside the target. Use three distinct witness
   keys (ownerAuthorized, managementAfterRestart, recoveryAfterRestart) and a fourth recoverySigner key
   matching the protected Relay pair. The complete signed legacy request includes serviceUid and serviceSlice
   (relative cgroup v2 slice path). Map the dedicated UID, subtree and all disks before shutdown.
   For Linux supervisor PID or thread-number reuse, capture `measureLinuxWriters(writers, serviceUid)`
   from `scripts/lib/linux-writer-identity.mjs` under independent control before shutdown, while all
   listed processes are still present. Independently retain and verify the old boot, dedicated account,
   initial PID/user/mount namespaces, process groups and start ticks. Include the exact capture as
   `writers.linux` in both witnessed requests and in the approval. Never reconstruct it after a restart.
   Without this binding any occupied number blocks recovery. Even with it, only the protected root
   supervisor's own kernel-verified tasks can reuse a number. A live old group number, an unrelated task,
   namespace mismatch, missing identity or observed change stops the attempt. This requires the initial
   Linux namespace layout supported by the probe. Preserve refusals and do not edit the inventory.
3. After witnessed cold start enter protected maintenance with all local, remote, login, alternate boot and
   installer writers excluded. Disable automatic restart and freeze the empty parent service slice. Keep the
   fence under independent control until publication completes. Run `sealOffline(directory, bytes, pin)`
   with action seal and no live connection. It requires root in the host PID and mount namespaces, a
   canonical state directory owned by the enrolled UID, no process under that UID (including a lingering
   user manager), an empty frozen cgroup and the legacy PID/group checks. A container, shared UID,
   hidden processes, uncontrolled slice, other disk writer or unproven exclusion is ineligible.
   The supervisor uses a short-lived probe under the enrolled UID with supplementary groups cleared.
   State, controller-updates, packages and operations must be canonical directories owned and writable
   by that UID with no group or other write access. Only a missing operations directory is created
   (0700). A new marker is published service-readable (0400). Existing entries are never re-owned or
   repaired. On refusal preserve the archive and stop. Both live processes must have the enrolled real,
   effective, saved and filesystem UID. Keep independent evidence outside this writable service tree.
4. Independently confirm the archived seal result before controlled launch. Obtain fresh signed reports
   binding the same boot pair, new connection and live launcher identities. Pin the returned archive digest
   as the offline field of the dispatch configuration. Call `dispatchOnce(directory, bytes, pin)` once.
   Local exclusive creation and fsync precede the external reservation and signature. Any existing slot,
   exception, crash, lost reply or accepted response requires observation only. Never delete a reservation,
   retry the write, infer absence, withdraw or change the original unknown operation.
5. After success and reconnect, use `verifyRecovery(directory, bytes, pin, journal, supervisor)` with the
   original dispatch config and a separately approved v1 verify request. Supply active (exclusive lease
   binding request and dispatchPin with expiresAt), now, read, observer (approved mTLS plan, peer, durable
   retention) and accounting (durable digest only after both chain and unattended ledgers are reconciled).
   Check failureReason and all required receipt hashes. Retain independent management and rollback coverage
   and complete the normal owner journal and fleet checks separately. No business probe proves recovery
   authorization or resolves a historical unknown.

### Isolated coverage

Run with built current and 0.3.66 checkouts, a temporary HOME and ARC_LEGACY_CHECKOUT pointing to the latter.

```sh
timeout 20 node --test --test-timeout=1000 scripts/lib/owner-preflight.test.mjs scripts/lib/linux-writer-fence.test.mjs
timeout 65 node --test --test-timeout=38000 scripts/legacy-update-drill.mjs scripts/business-observer-drill.mjs
```

The drills exercise real Unix HTTP, loopback Relay HTTP/WS, old processes, interrupted publication, a lost
response, gateway restart, concurrent dispatch, receipt reconciliation and mutual TLS. Boot history, frozen
slice archive, enrollment, release contents, ledger facts and business data are disposable fixtures. They do
not establish host-level Linux exclusion, actual power cycling, production signing authority or live business health.

### Durable authority for one management domain

Use Node 24 on one independently managed machine. All gateways for the same fleet must share the same
protected local SQLite database and trusted clock. The database is outside the Controller account, on
durable storage with working SQLite locks and fsync. Separate databases, file copies, network shares
and active-active management machines are unsupported. Protect the clock and storage against rollback
externally. Never recreate, restore one table or clone the file to clear a blocked transition.

1. During explicit provisioning call `initializeRecoveryStore(file, approvalKey)` from
   `scripts/lib/recovery-store.mjs` once. The parent is a canonical 0700 directory. The file is created
   exclusively with mode 0600. Register the returned store UUID and the separately approved physical
   machine and installation mapping with the independent signing service. The approval key is a public
   Ed25519 KeyObject distinct from the three witness keys and recovery signer. No signing key belongs
   in this database. The lower-level storage API is internal to the trusted authority process.
2. Call `recoveryAuthority(file, { grant, signature, config, approvalKey }, ports)` from
   `scripts/lib/recovery-authority.mjs`. The grant has domain `arc-recovery-lease-v1`, store UUID,
   machine (physical identity digest), active (exact lease from the protected channel), and baseline
   (the independent accounting digest described below). Supply the raw external signature over UTF-8
   JSON.stringify(grant) and the original approved config bytes. Lease timestamps are positive epoch
   milliseconds on the common clock with a maximum 120 s interval. Use a distinct attemptId per lease.
   Bind each lease to exactly one action and immutable request. Expiry, revocation, clock rollback, lost
   storage or a spent attempt forbid reuse. The database excludes overlapping machine, Host or installation.
3. Supply the authority to ownerGateway for seal or dispatch. Provide synchronous monotonic `now()`,
   `reports(active)`, `read(active, host)`, `local(active)` (independent Controller team-status), and
   `approve(proposal, bytes)`. The latter returns a raw signature over the exact proposal bytes, a JSON
   object containing domain `arc-recovery-transition-v1`, lease (SHA-256 of the signed grant body),
   action (retain, claim, sign or dispatch), and digest (SHA-256 of bytes). The external approver must
   validate the current grant, the full content and its provenance, including the original offline
   measurement, before approving each transition. Never automatically approve an arbitrary digest.
4. Provide separate `sign(lease, payload)` and `dispatch(lease, approval)` ports as described above.
   Use the grant digest to fence the effect at its actual destination. The remote endpoint must enforce
   current authorization, bounds and no retry, including on loss of authority connectivity. A local
   database cannot atomically commit a remote operation. Each reservation is committed with FULL sync
   before invoking the port. A crash before the effect can leave a permanently consumed reservation.
   A lost reply can mean the effect already happened. In both cases use independent readback only.
   Revoke explicitly using `authority.revoke()`. Closing via `authority.close()` leaves a live lease
   occupied until expiry. Each new process needs a fresh approved attempt, including after a crash.
5. For business verification, retain the original dispatch config and pin. Obtain a fresh signed grant
   whose active request is the approved verify journal binding, with configDigest and dispatchPin both
   set to the original digest. The machine, registration, baseline and committed dispatch reservation
   must match. Supply `ports.observer(journal)` for mTLS and pass `authority.supervisor()` to verifyRecovery.
   The adapter retains probe evidence and accounting receipts in the scoped immutable archive. Nominal
   dispatch reservation alone cannot establish success. Continue to require exact Relay and live readback.

Use `ledgerBaseline(view, local)` in `scripts/lib/recovery-ledgers.mjs` on an independently reviewed,
complete, quiescent inventory. Pin it before dispatch. The approver must establish the expected bot/day
coverage, including days at risk of pruning, and account for any approved empty collection. A filtered
Relay inventory alone cannot prove that an absent historical day never existed. Do not replace missing
rows with empty arrays. Compare chains and daily unattended usage, seat and queue identities, and
Controller FIFO acknowledgements joined to Relay receipts by Team/member. Reject missing, unmatched,
unsettled or duplicate evidence, counter changes and queue drift. Use a dedicated probe outside the
accounting scope. This conservative adapter cannot settle legitimately changing ledgers or unrelated
historical streams. Keep such cases isolated for an independent review.

Run the storage drill with `timeout 90 node --test --test-timeout=16000 scripts/recovery-authority-drill.mjs`
and the accounting suite with `timeout 20 node --test --test-timeout=1000 scripts/lib/recovery-ledgers.test.mjs`.
The storage drill races two processes, terminates a writer at four boundaries, and checks recovery using
the same file. It uses test bytes at the storage boundary. The legacy update drill uses the gateway,
authority, disposable external approval and real transports. No drill establishes actual remote fencing,
host-level exclusion, full unattended day coverage or production authority.
