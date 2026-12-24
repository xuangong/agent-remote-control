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
3. After witnessed cold start enter protected maintenance with all local, remote, login, alternate boot and
   installer writers excluded. Disable automatic restart and freeze the empty parent service slice. Keep the
   fence under independent control until publication completes. Run `sealOffline(directory, bytes, pin)`
   with action seal and no live connection. It requires root in the host PID and mount namespaces, a
   canonical state directory owned by the enrolled UID, no process under that UID (including a lingering
   user manager), an empty frozen cgroup and the legacy PID/group checks. A container, shared UID,
   hidden processes, uncontrolled slice, other disk writer or unproven exclusion is ineligible.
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
