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
