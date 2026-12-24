# Maintenance of Team writers

For releases, apply [independent release control](owner-release.md) throughout. The actions below describe individual operations for the approved driver. For ordinary releases admit eligible installations in parallel. Recheck each returning installation against its own approval and generation.

For a [routine website and Relay deployment](owner-release.md#routine-website-and-relay-deployment),
reuse the existing reviewed plan after automated comparison with current registrations,
the live v2 binding and both configurations. Age alone never invalidates the plan.
Preserve existing holds and pins. The first protected transition and device maintenance
have additional requirements below.

For device maintenance an account owner coordinates from outside the affected sessions and their Controller. The operator keeps an independent management connection and a record of full Host IDs, versions, scope, previous holds, queue IDs, receipts and balances. Treat multiple registrations, alternate consumers, replacement roles and shared native sessions as one ownership group until independently accounted for. Do not change roles, move bots or pair replacement Hosts during the window. A hold follows the specified Host ID only. Never infer drain from elapsed time, silence, a process count or a missing live snapshot.

## Local owner approval

Controllers with local owner approval require a signed request for `host team-status`, `host providers path` and `host note set` on the management channel. The installation ID and the full command including any destination are part of the signed message. Team status stays local. Other management reads keep their existing interface. Relay sign-in and the public Remote protocol are unchanged.

1. Use a dedicated Ed25519 signing key in an independently protected signing environment. See the [first transition requirements](team-owner-review.md#first-transition-to-signed-management). Keep its private key inaccessible to managed sessions and the Controller account. Pin the public value in the [persistent installation file](owner-key.md). Provision it before startup. Rotation takes effect on daemon restart. A missing or invalid key disables these commands.
2. Run the matching CLI in the owner's interactive terminal. It displays a single JSON line on stderr. Check the domain `arc-local-host-v1`, installation ID, nonce and exact request in the trusted signing environment. Approve only a request you initiated. The line can contain a private note or path, so keep it out of transcripts and logs.
3. Sign the exact UTF-8 line without the trailing newline using Ed25519. Enter the base64 signature at the prompt within two minutes. A challenge is single-use. A timeout or restart requires a fresh request. Standard output remains the same JSON and can feed a local verifier.

Update the CLI and daemon together. An older daemon lacks this protection. A newer daemon refuses unsigned requests from older clients. This check protects the management API. Use OS isolation to keep sessions from directly accessing the daemon's files, process or launch configuration. Protect the owner's terminal and signing channel separately.

## Before the first protected deployment

The previous Relay has no maintenance endpoint and old Controllers have no local Team status command. A new Relay cannot attest to work that crossed its own first disconnect. Prepare the protected forward and recovery builds and compare their saved state round trip before starting.

1. Use the existing owner controls to pause affected routines, bot inboxes and automatic goals where appropriate. Record previous settings. An unattended pause alone still admits claims and delegation. Keep direct writers, local CLI callers, hooks, new delegations, alternate routes, and autonomous runtimes quiet by independent operator controls. Any accepted claim, terminal, retry, background task, pending interaction or goal needs positive settlement. Preserve dormant history. Do not replay a disputed task.
2. Reconcile both ledgers and actual delivery acknowledgements with independent owner metadata. Unknown results or an uncontrolled path block the affected transition. Keep the old writers isolated across disconnect, registration and replacement using an existing administrative maintenance window. Offline alone is insufficient. Retain the queues, work records and original account state. If the operator cannot enforce this before the first disconnect, defer that transition.
3. Require a launch environment that selects only Codex. The protected builds support AGENT_HOST_CODEX_ONLY=1 for startup, rescans and executable checks. Use ARC_LOCAL_CODEX_ONLY=1 for the development instance. Controller 0.3.63 ignores the new setting. Old provider settings can suppress disabled providers, but changing a setting also triggers a scan. Do not use a change that would start another provider or disrupt other sessions. Verify the actual manager environment and old rollback launcher independently.
4. Only after independent drain and isolation, switch the Relay. Keep the external hold through the protected handoff below. Never use an unprotected recovery Relay after a hold or revision pin exists. Such a Relay can silently discard the field on registration or an unrelated write.

## Protected handoff

The owner calls GET and POST on /v1/remote/teams/maintenance/HOST_ID, substituting the full registered ID. Use agent-remote-controller api with the method, path and a JSON --body for POST. Read GET before each action. Use the last returned generation for that Host. A stale action fails. After an uncertain result read again before proceeding.

- Inspect the identifiers, activity, queued IDs, unsettled deliveries, goals, background tasks, routine runs, chain usage and unattended ledger rows. These are observations of retained evidence. An absent historical receipt proves nothing. Match the Team ID and member ID with the local owner's agent-remote-controller host team-status output. Compare the main session's acknowledged sequence and lastAck with the Relay receipt. A local null live value means unobserved. Resolve active claims, unknown targets, counter failures and unsaved state before attesting drain. Preserve unsettled deliveries and pending reports with their original progress. Pending delivery alone never blocks upgrade or recovery. Isolate uncertain effects and respect retained server blockers.
- Send {"action":"drain","generation":0} with the actual generation. This holds Team claims across the Host including subsequent polls. Optional seats is an array of GET seat keys for a narrower pause. The Relay withholds queued delivery and active goal revisions, blocks direct sends to recorded Team anchors on its streams, command route and outbox, and still accepts settlement. Producers may enqueue. Preserve queue identity. A partial hold can be cancelled with {"action":"cancel","generation":1}. A Host fence requires a Host-wide drain.
- The operator must separately prevent local inputs and native starts, reconcile already forwarded or buffered commands, alternate identities and earlier applied native goals, and verify no active writer remains before attesting drain. Record any missing final acknowledgement for independent follow-up. Check other sessions before any restart. The local status command reads metadata and never takes a lock.
- Send {"action":"fence","generation":1,"localDrainConfirmed":true} only after that verification. This is an explicit owner attestation. The Relay also checks its retained blockers. All Team calls from that Host are then rejected, including late terminals. Ordinary non-Team sessions and the management channel remain available. The fence survives restart. Maintain external controls against unregistered writers and other Host IDs.
- The per-Host update command is agent-remote-controller host update --host HOST_ID --version VERSION --operation-id OPERATION_ID. Confirm the advertised release, installed version, expected full Controller revision, registration, health and preserved evidence. The command with a version initiates installation immediately. Reconcile the same operation after an uncertain result. Keep the independent operator outside the target set.
- After all shared consumers are safe, send {"action":"release","generation":2,"targetRevision":"APPROVED_FULL_COMMIT","localDrainConfirmed":true} with the actual lowercase 40-hex Controller revision. The registered target must be online and different from the known fenced source. The released pin continues to reject any other or missing revision. For a subsequent upgrade use the reviewed open-pin procedure below where supported, or plan a new drain and fence while the pinned revision is connected. If an unexpected revision arrives, restore the pinned build under isolation first.
- Reconcile post-release evidence before restoring previously enabled inputs and schedules. Keep disputed work held. Recover the complete state using the matching protected rollback branch and the approved Controller build. Never copy back one ledger or discard a pin.

## Owner-authorized forced first upgrade

If the owner explicitly accepts interruption, keep the initial whole-Host drain during the update. Preserve the reviewed Host and installation inventory, pre-update revisions, outstanding message IDs, receipts and ledgers. Use the official release with the reviewed first-load plan. Offline Hosts stay drained. Check each operation by ID before any retry. Private tasks or an unreported terminal may be lost. Never attest to a local drain on the strength of an upgrade.

After independently verifying that the updated Host has registered with the published full revision and its installation still matches, read the maintenance inventory. For an initial whole-Host drain without a prior pin, the owner can POST `{"action":"resume_updated","generation":1,"targetRevision":"APPROVED_FULL_COMMIT","acceptInterruption":true}` with the observed generation and verified revision. This resumes queued work and new input and pins the revision. It preserves disputed outcomes for reconciliation and does not mark a claim settled or replay a terminal. Re-read the inventory to confirm the open phase, incremented generation, matching pin and no fence. A partial drain, registration conflict, prior pin, fence or absent or mismatched live revision requires separate reconciliation.

### Optional automatic admission for returning installations

Before requesting the update, the owner may authorize a specific release for each reviewed installation, including an offline one. Use the original first-load plan and the published Controller manifest. Read the inventory and POST to `/v1/remote/teams/maintenance/HOST_ID` only for the reviewed whole-Host drain at generation 1. Substitute the installation digest from the plan, the exact version and the full revision.

```json
{"action":"authorize_update","generation":1,"installation":"INSTALLATION_SHA256","version":"0.3.64","targetRevision":"APPROVED_FULL_COMMIT","acceptInterruption":true}
```

1. Read back `drain` generation 2 and compare `approval` to the plan. The authorization survives a Relay restart. It sends no command, and an offline Host stays offline.
2. When the Host returns, use the ordinary owner update through the Relay with a fresh operation ID. The Relay matches the published update target and durably adds `approval.operation` before forwarding that one request. Read back generation 3. If the request is uncertain, inspect the recorded operation and Controller status. A different target, a bridge or a second attempt requires separate review.
3. On registration and heartbeat the Relay checks the same installation and live full version and reads the Controller status. Only success for the recorded operation and version with an update timestamp later than the request qualifies. Missing evidence, a clock behind the Relay, or a local update outside the owner route leaves the drain in place. No update or disputed work is retried.
4. Read back generation 4, `open`, the approved revision, `fenced: false`, no held seats and the matching `completedUpdate.operation.id`. Ordinary queued work can resume. Preserve disputed receipts and accounting evidence separately.

To withdraw a pending authorization, POST `{"action":"revoke_update","generation":3}` with the observed generation (2 or 3). This advances the generation and keeps the whole Host drained. It cannot stop an update already requested. Verify the resulting inventory before any manual recovery. While approval is pending, ordinary cancel and manual resume are refused. Fencing after an independently verified local drain invalidates the approval. Later maintenance cannot reuse the authorization. Cancelling a later drain retains the installation, version and revision checks until a fenced release replaces the pin.

Use a recovery Relay with these same checks. An older reader may retain the extra fields on unrelated writes while ignoring their meaning. Isolate writers before any switch and test the pending, revoked and completed states through the actual recovery build. Never let a legacy maintenance action replace a pending approval.

## Delivery recovery across upgrades and rollback

Keep writers isolated during mixed-version operation. Full polling works with an older peer, but recovery from a lost claim reply requires both the Relay and the Controller to support repeated claims. Verify this for the recovery build as well before restoring delivery.

A Controller may reclaim a dispatching message only for the same recipient with a durable pre-dispatch marker and no native receipt. A saved acceptance permits settlement alone. Keep legacy claims without that marker, unknown outcomes and disputed seat creation in needs_input under review. Reconcile them independently before any manual action. Never replay them automatically or remove a hold to test them.

Run the following in each candidate checkout with PEER set to the absolute path of the other checkout. These targeted tests switch implementations at restart and check delivery, maintenance state and accounting.

```sh
export ARC_DELIVERY_PEER="${PEER:?Set PEER to the other checkout}"
export ARC_ACCOUNTING_PEER="$PEER"
pnpm test:unit agent-controller team-dispatch.test.ts chain-reports.test.ts legacy-turn-usage.test.ts
pnpm test:unit agent-relay-core team-negotiation.test.ts seat-retry.test.ts sub-goal-calls.test.ts team-routes.test.ts team-poll-delta.test.ts teams.test.ts sub-sessions.test.ts routines.test.ts --maxWorkers=1
```

## Optional Cloudflare first-load drain

Set the single Worker variable `AGENT_REMOTE_INITIAL_TEAM_DRAIN` on **both** the protected release and its recovery build when a reviewed list of legacy writers needs a hold before the first reconnect. Leave it absent for ordinary deployments. Absence makes no new holds and never deletes existing holds. No live scope is checked into Wrangler configuration.

Prepare a local JSON document with `count` from the independent operator inventory and `writers` containing exactly the affected registrations. Each row has `host` and `installation`, the respective lowercase SHA-256 digests of UTF-8 JSON.stringify([hostId]) and JSON.stringify([installationId]). Include offline writers and alternate registrations. Do not put raw identifiers, credentials or message data into the file. Run from the checkout root.

```sh
node packages/agent-relay-cloudflare/scripts/initial-team-drain.mjs < reviewed-scope.json
```

Require success and compare the complete output line from each protected checkout. In v2 each entry concatenates the two fixed-width digests in Host and installation order. The binding contains v2, the SHA-256 digest of the sorted JSON writer array, and its one to 128 entries, separated by colons. Verify the deployment service accepts its full length. A checksum detects accidental truncation. It does not authenticate a list or prove the operator discovered every consumer.

### Offline deployment preflight

Use one reviewed JSON plan outside the repository, accessible to both deployments. Keep the scope and snapshot independent. The plan has five fields.

| Field | Required values |
| --- | --- |
| target | worker, origin and config for the approved Relay. Use the exact deployed profile, either wrangler.jsonc or wrangler.journals-enabled.jsonc. |
| snapshot | Independently recorded worker, origin, config, complete true, count of all observed registrations and hosts. Each row has host and installation digests and an explicit affected boolean. Affected rows also need the build digest and state online or offline. |
| scope | The count and writers document used by the binding generator. Include every affected registration and no others. |
| forward | worker, origin, config and binding generated in the forward checkout. |
| recovery | worker, origin, config and binding generated in the recovery checkout. |

Use the Worker name from the intended Wrangler configuration and the exact AGENT_REMOTE_RELAY_URL as origin. The snapshot must describe the intended destination and be current at the admission barrier. Run in both protected checkouts before any deployment.

```sh
node scripts/release-controller.mjs --check-team-drain --team-drain-plan /absolute/path/to/plan.json
```

This command performs local checks only. It validates the selected local configuration, independent affected set, duplicate or changed registrations, destination and both complete bindings. On the approved deployment, append `--team-drain-plan /absolute/path/to/plan.json` to `pnpm deploy:relay` or `pnpm release:controller`. Both use the checked config for Wrangler listing and deploy and pass the exact binding through `--var`. A raw shell variable is refused. The script checks for a legacy baseline using the latest local relay-deployed tag and checks again at deploy. A known legacy baseline requires a plan. Check tag freshness and the actual Cloudflare account, live version and profile independently. The offline checker cannot see remote settings, a missing tag, a stale snapshot or an installation omitted from both sources. Always pass the plan during the transition. Do not use a bare Wrangler command or roll back to the pre-protection version.

### Runtime behavior and recovery

At runtime start and alarm recovery the Relay commits a generation 1 whole-Host drain for each matched Host without a hold, then checks the durable state again before opening brokers. Existing whole-Host drains, fences and released revision pins survive restart. The v2 selector also guards later registrations. If only one of the two identifiers matches, or an intended writer lacks a verified whole-Host hold or release, that writer's Team calls are refused, including settlements. Owner maintenance reads show fenced true. Other registrations and account management stay available. Keep the binding in place through reconciliation. The extra drift protection is process-local. Correct the inventory and redeploy the reviewed selection before releasing a changed registration. A simultaneous change of both IDs or a previously unknown alternate consumer requires external exclusion. Keep external controls through verified durable coverage. Remove the bootstrap setting on both builds only after release and before a new maintenance cycle.

A malformed binding or an uncertain storage commit prevents the shared primary Relay object from serving **all accounts**. In Worker tests the health, authentication, owner management and uplink paths return 503. The static index, assets and file frame can still return 200. Use an independent deployment channel for repair. Do not remove the setting to get a green health check. The original v1 selector cannot disambiguate changed registrations and retains its strict startup check. Generate v2 on both builds for this operation.

Verify each selected Host through the owner maintenance GET before relaxing external controls. New Team claims and repeat claims are blocked even on first reconnect. Existing settlements are accepted while draining. Registration, the management uplink and unrelated Hosts remain available. Audit any lost claim response independently. Do not force a fence, replay a terminal, rely on a successful registration as proof of drain or infer that previously delivered input stopped. This protects Team admission after the switch. Before the first disconnect still control autonomous starts and alternate paths, settle accepted work, verify terminal outcomes and budgets, preserve queue IDs and keep an independent management path.

### Isolated cross-version check

Use prepared checkouts with local dependencies, the previous release at d7bd65367 and a built recovery Worker. From the protected checkout, set LEGACY_ROOT and RECOVERY_ROOT to their absolute paths. Repeat from the recovery checkout with the forward Worker as its peer. The legacy fixture is test-only and must never be deployed.

```sh
scratch=$(mktemp -d)
timeout 25 node packages/agent-relay-cloudflare/test/build-legacy-team-worker.mjs "$LEGACY_ROOT" "$scratch/seed.js" &&
ARC_TEAM_LEGACY_WORKER="$scratch/seed.js" ARC_TEAM_RECOVERY_WORKER="$RECOVERY_ROOT/dist/cloudflare/worker.js" \
  timeout 45 pnpm --filter @orchardworks/agent-relay-cloudflare exec vitest run --maxWorkers=1 --testTimeout=30000 test/initial-team-drain
```

Without these optional test paths, the test uses the local format-4 fixture and reopens the same build. With both provided, Miniflare loads the legacy store and alternates the two Worker entries against the same SQLite state during drain, fence and release. The accounts, keys, Controller registration frames and work are synthetic.

## Routine receipt review

A missing main turn report keeps the run open. A later overlap is a separate skipped occurrence. Pause the affected routine and keep the original input untouched. Use the following read-only checks from the owner account.

1. Record the review time in UTC, operator, bot, run number and chain from the routine card. Read the maintenance GET for the current Host. Match the chain in `seats[].routineReviews`. Save the routine ID, due time, observed start, source Team and member IDs, delivery ID and missing evidence. Record any differences on a second read.
2. Read the maintenance GET on the original Host as well if the bot moved. Match the original Team, member and delivery in `seats[].routineReceipts`. On that machine, use the local owner's `agent-remote-controller host team-status` to match the same receipt and chain. Preserve the stages and any recorded end time. Keep conversation content and credentials out of the record.
3. For a missing binding or conflicting evidence, keep the case open for operator reconciliation of the original native input, matching turn and terminal outcome. A start still needs proof of accepted delivery. A terminal needs the original native turn end. A counter needs the preceding and ending native totals. For idle or acknowledgement, reopen the original session without submitting input, let activity finish, and reconnect the original Controller. Cleanup retries only its acknowledgement. An unavailable session is unknown.
4. Record the final disposition and supporting identifiers. Require the same run to show a verified result and compare the original day's routine and account usage before resuming. Record any missing ledger day as unknown. If evidence remains insufficient, preserve the case and leave that routine paused. There is no force-complete action. Never edit the ledger, redirect the receipt, run a test or resend the input to infer the outcome.

## Refusal before download

A Controller with a missing, invalid or changed owner key can return HTTP 409 with
`code: owner_key_required`, `dispatched: false`, the operation ID, version and
a recovery message. Read the maintenance inventory to verify settlement. Only
a matching direct reply for the new binding on the same live registration can
replace the pending operation with `refusedUpdate`. The generation advances
and the initial whole-Host drain or previous open pin stays in effect.
Restore the independently reviewed owner key and restart before considering a
new operation with a fresh ID. A previous Controller, a generic 409, a missing
reply, an idle status or conflicting records leave the outcome unknown. Never
infer refusal from timing or replay a historical request.

## Later owner updates of a reviewed open Host

Keep the reviewed registration binding in both deployment builds when using this path. For an open Host with a revision pin, an owner update through the Relay now records the selected installation, published target and operation before dispatch. The existing pin stays effective while the update runs. A registration or heartbeat advances it only after the same installation reports the target version and revision and a fresh success for that operation. A return to the previous revision remains isolated. An explicit drain or fence still follows the protected handoff above.

Read the maintenance inventory after every update. Require the target revision, open phase, no fence, no pending update and a matching completed operation. Inspect an uncertain request by its original operation ID. The Relay blocks another POST while the binding is pending. If the update definitively failed and the original build remains connected, the owner can withdraw the pending operation with `{"action":"revoke_update","generation":N,"operationId":"ID"}` at the maintenance endpoint. Withdrawal cannot stop a running installation. Verify the original pin before requesting another update.

For an already upgraded first open pin at generation 2 with no recorded operation, independently compare the reviewed installation, previous pin, published latest release, live registration and successful Controller update receipt. The owner can POST to `/v1/remote/hosts/HOST_ID/controller-update/reconcile-team` with `generation`, `sourceRevision`, `targetRevision`, `installation` (reviewed digest), `version`, `operationId`, `updatedAt` (exact receipt timestamp) and `acceptInterruption: true`. This can resume queued work immediately. The Relay checks the receipt again and changes only the open pin and generation. Verify generation 3, the target revision and no fence in a new inventory. Never replay a disputed delivery.
