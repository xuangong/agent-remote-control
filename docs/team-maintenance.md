# Maintenance of Team writers

An account owner coordinates from outside the affected sessions and their Controller. The operator keeps an independent management connection and a record of full Host IDs, versions, scope, previous holds, queue IDs, receipts and balances. Treat multiple registrations, alternate consumers, replacement roles and shared native sessions as one ownership group until independently accounted for. Do not change roles, move bots or pair replacement Hosts during the window. A hold follows the specified Host ID only. Never infer drain from elapsed time, silence, a process count or a missing live snapshot.

## Before the first protected deployment

The previous Relay has no maintenance endpoint and old Controllers have no local Team status command. A new Relay cannot attest to work that crossed its own first disconnect. Prepare the protected forward and recovery builds and compare their saved state round trip before starting.

1. Use the existing owner controls to pause affected routines, bot inboxes and automatic goals where appropriate. Record previous settings. An unattended pause alone still admits claims and delegation. Keep direct writers, local CLI callers, hooks, new delegations, alternate routes, and autonomous runtimes quiet by independent operator controls. Any accepted claim, terminal, retry, background task, pending interaction or goal needs positive settlement. Preserve dormant history. Do not replay a disputed task.
2. Reconcile both ledgers and actual delivery acknowledgements with independent owner metadata. Unknown results or an uncontrolled path block the affected transition. Keep the old writers isolated across disconnect, registration and replacement using an existing administrative maintenance window. Offline alone is insufficient. Retain the queues, work records and original account state. If the operator cannot enforce this before the first disconnect, defer that transition.
3. Require a launch environment that selects only Codex. The protected builds support AGENT_HOST_CODEX_ONLY=1 for startup, rescans and executable checks. Use ARC_LOCAL_CODEX_ONLY=1 for the development instance. Controller 0.3.63 ignores the new setting. Old provider settings can suppress disabled providers, but changing a setting also triggers a scan. Do not use a change that would start another provider or disrupt other sessions. Verify the actual manager environment and old rollback launcher independently.
4. Only after independent drain and isolation, switch the Relay. Keep the external hold through the protected handoff below. Never use an unprotected recovery Relay after a hold or revision pin exists. Such a Relay can silently discard the field on registration or an unrelated write.

## Protected handoff

The owner calls GET and POST on /v1/remote/teams/maintenance/HOST_ID, substituting the full registered ID. Use agent-remote-controller api with the method, path and a JSON --body for POST. Read GET before each action. Use the last returned generation for that Host. A stale action fails. After an uncertain result read again before proceeding.

- Inspect the identifiers, activity, queued IDs, unsettled deliveries, goals, background tasks, routine runs, chain usage and unattended ledger rows. These are observations of retained evidence. An absent historical receipt proves nothing. Match the Team ID and member ID with the local owner's agent-remote-controller host team-status output. Compare the main session's acknowledged sequence and lastAck with the Relay receipt. A local null live value means unobserved. Resolve active claims, unknown targets, unsettled deliveries, pending reports, counter failures and unsaved state before proceeding.
- Send {"action":"drain","generation":0} with the actual generation. This holds Team claims across the Host including subsequent polls. Optional seats is an array of GET seat keys for a narrower pause. The Relay withholds queued delivery and active goal revisions, blocks direct sends to recorded Team anchors on its streams, command route and outbox, and still accepts settlement. Producers may enqueue. Preserve queue identity. A partial hold can be cancelled with {"action":"cancel","generation":1}. A Host fence requires a Host-wide drain.
- The operator must separately prevent local inputs and native starts, reconcile already forwarded or buffered commands, alternate identities and earlier applied native goals, and verify no affected turn or report remains. Handoff to the independent operator includes the coordinator's own final acknowledgement. Check other sessions before any restart. The local status command reads metadata and never takes a lock.
- Send {"action":"fence","generation":1,"localDrainConfirmed":true} only after that verification. This is an explicit owner attestation. The Relay also checks its retained blockers. All Team calls from that Host are then rejected, including late terminals. Ordinary non-Team sessions and the management channel remain available. The fence survives restart. Maintain external controls against unregistered writers and other Host IDs.
- Upgrade a single drained leaf with agent-remote-controller host update --host HOST_ID --version VERSION --operation-id OPERATION_ID. Confirm the advertised release, installed version, expected full Controller revision, registration, health and preserved evidence. The command with a version initiates installation immediately. Reconcile the same operation after an uncertain result. Repeat serially with the operator Host last.
- After all shared consumers are safe, send {"action":"release","generation":2,"targetRevision":"APPROVED_FULL_COMMIT","localDrainConfirmed":true} with the actual lowercase 40-hex Controller revision. The registered target must be online and different from the known fenced source. The released pin continues to reject any other or missing revision. Plan a new drain and fence while the pinned revision is connected before any subsequent upgrade. If an unexpected revision arrives, restore the pinned build under isolation first.
- Reconcile post-release evidence before restoring previously enabled inputs and schedules. Keep disputed work held. Recover the complete state using the matching protected rollback branch and the approved Controller build. Never copy back one ledger or discard a pin.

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
