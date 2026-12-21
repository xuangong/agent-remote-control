# Owner review for Controller 0.3.65

Use Node 22 or later. This offline helper reads one JSON object from stdin and writes one advisory or a stop reason. It never calls the Controller, signs, locks, authorizes, sends an update or changes a hold. Keep the [maintenance procedure](team-maintenance.md) and the independent owner connection throughout. A summary can be fabricated or replayed. Accept only a live handoff from the actual owner through an independently authenticated channel. Never use a session or an observer as the owner.

## Local owner

1. Match the full Host and installation to the reviewed installation inventory. Isolate local writers, inputs, native starts, schedules and alternate consumers. Check ordinary sessions too. Keep external controls in place until the operator confirms readback. Each Windows and WSL registration requires its own review even on one PC.
2. In a trusted interactive terminal at the trusted checkout, substitute the full Host ID and a fresh review UUID supplied by the independent operator. On macOS, Linux and WSL use a terminal in that installation. On Windows use PowerShell 7.4+ under the installation owner, with the Windows CLI. The same pipeline works on both. Keep stderr on the terminal. Check both commands for errors.

```sh
agent-remote-controller host team-status | node scripts/team-owner-review.mjs local HOST_ID REVIEW_UUID
```

3. Give the operator only the summary and independently confirm the installation, external controls and disposition of other work. Do not save raw output, prompts, signatures or keys. A queued delivery, a pending acknowledgement, a retained report or a failed notification alone permits continued review. Keep original IDs, stages and counters in their source stores. An unavailable live state, active operation or uncertain effect isolates the affected member. An unsaved record or interrupted local turn needs independent reconciliation. Neither empty inventories nor a signature establish silence.

The original 0.3.64 and 0.3.65 builds have no local signing challenge. Run the pipeline personally. A refused or unavailable command stops review. Earlier builds without Team status cannot provide this evidence. Do not replace the CLI alone or restart a busy daemon to get a new capability.

With matching CLI and daemon builds that support signed local approval, the owner must already have pinned the public key in the trusted launcher before daemon startup. Confirm the installation, domain, nonce and exact local request in the independent signing environment. Respond once to the CLI prompt within its two-minute limit. The review UUID is separate from the signing nonce. Only stdout goes to the helper. Signed and legacy stdout look alike. The helper cannot verify a signature or infer daemon capabilities. Never redirect stderr into the pipeline.

## Independent operator

For each stage issue a new review UUID and record it as spent after one attempt. Use synchronized clocks and UTC epoch milliseconds. Start the first read before the owner pipeline and finish the second after it. Complete review within 120 seconds of starting. This is a conservative local freshness limit. A restart, disconnection, change or delay invalidates the observation immediately. Recheck live state just before acting.

Pipe a single JSON object with these fields into `node scripts/team-owner-review.mjs review` in a private operator terminal. Use the original reviewed plan and authenticated management reads. See the synthetic fixture in [the tests](../scripts/team-owner-review.test.mjs) for the complete object.

- `plan` contains `host`, `writer` (the original matching scope.writers entry with host and installation digests), `source` and `target` (version and full revision from the reviewed releases), `challenge` (review UUID), `previous` (prior successful operation ID), `operation` (fresh update UUID retained across stages), `stage`, and for installed/released checks `requestedAt` from the update journal. Require an independent receipt for the previous operation. Preserve the original journal through any restart.
- `local` is the owner's current summary. Never retimestamp stored output.
- `before` and `after` each contain `observedAt` (start and end respectively), `installation` (digest independently rechecked against the actual installation, never copied from the plan), `registration` (id, access, online and controller from the unique matching owner row of `host list --full`), `maintenance` (complete GET `/v1/remote/teams/maintenance/HOST_ID`), `status` (phase, version, operationId, updatedAt from GET `/v1/remote/hosts/HOST_ID/controller-update`) and `release` (release object from GET `/v1/remote/controller-release?refresh=1`). Use `agent-remote-controller api GET` on the verified Relay account. Check health and all other diagnostics separately. The digest is lowercase SHA-256 of the UTF-8 JSON array containing the installation ID as its only string. Where independent binding evidence is unavailable, stop.

### Pinned 0.3.64

Only the original generation-2 pin and its immediate successors are supported. Review one Host at a time. Never automate a POST from the advisory. The operator still needs independent installation, health, full-Host scope, receipt, timing, owner authority and local isolation checks at each step.

| Stage | Expected readback | Remaining operator check |
| --- | --- | --- |
| open | open 2, source pin | Confirm no concurrent maintenance and review whole-Host drain |
| drained | drain 3, source pin | Confirm actual local drain before considering a fence |
| fenced | fenced 4, source pin | Check the update journal. Only a never-sent operation can be considered for dispatch |
| installed | fenced 4, target registered | Reconcile the same successful operation and other consumers before considering release |
| released | open 5, target pin | Reconcile evidence and health before restoring prior inputs |

Resolve uncertainty by reading the original operation. Never resend to resolve silence. Unexpected generations, pending updates, cancellations, old receipts and binding changes require fresh reconciliation. Delivery and accounting progress may change between reads. The helper fingerprints each observation without settling anything. Do not clear history.

### First-load drain on 0.3.56 or 0.3.63

Leave offline installations drained. Only an owner who explicitly accepts interruption can select the [first-load authorization procedure](team-maintenance.md#optional-automatic-admission-for-returning-installations). The helper cannot provide that permission. Generation 1 needs the original whole-Host plan. Verify authorization at generation 2 and operation binding at 3. Revocation, missing approval, unconfirmed operation or a different installation requires reconciliation. Never substitute a pinned upgrade or infer settlement.

Only after automatic completion, use `initial-complete` with the recorded operation and original source, omitting `previous` and `local`. This checks the generation-4 target pin and the Relay's completed installation and operation receipt against both reads. It only compares a historical result. It cannot authorize a pending update, attest to local drain or restore inputs.

## First transition to signed management

The signing feature belongs to a later candidate. It cannot be used to authorize installing itself. On the published builds, use the existing owner procedure above. Keep the external recovery operator available before making a transition. A pre-existing open pin with a pending or completed update has a different generation sequence. Follow [later owner updates](team-maintenance.md#later-owner-updates-of-a-reviewed-open-host) on a compatible Relay. Never convert such a record into a drain receipt to make this release-specific helper accept it.

The candidate reads the trusted public key at daemon startup. Starting without it disables local Team status, provider path selection and setting a Host note. Ordinary Host reads, status and the update route remain available under their existing access checks. The generated launchd job, systemd unit and Windows Startup script do not explicitly persist this setting. Do not assume that an interactive export reaches the login job or survives an installer rewrite. Stage the public setting in a trusted persistent launcher and prove it survives restart in isolation before rollout. Keep the matching CLI and daemon together. Loss of the setting requires external recovery of the trusted launch configuration and a controlled restart. A new challenge is required after every restart.

No separate physical device is a protocol requirement. The owner can use an already isolated signing environment if the owner, signing key, trusted display and input are protected from the Controller account and managed sessions. Sharing a terminal or copying a private key into the Controller account fails that condition. Without a trusted signer and durable launch configuration, defer the signed build. Keep the independent recovery route accessible without a successful local challenge.

## Independent recovery interface

The external driver retains its own release journal, approved installation list and authority. It must be able to stop, inspect and recover without Team, Relay or the target process. This helper is optional supporting evidence when observations exist. Missing input never authorizes an action and must not disable that separate control plane.

For the 0.3.65 review only, pass the same input to `node scripts/team-owner-review.mjs journal`. Include the v1 external request as `request`. Bind the separately approved plan to `releaseId`, starting `generation`, `driverStage`, `driverOperation` and `attemptId`. Reconciliation also binds `pendingOperationId` without declaring an outcome. The driver operation differs from the Controller update UUID in `plan.operation`. A new driver attempt requires fresh observations. Compare all request fields again at consumption.

The result echoes version, releaseId, targetCommit, baselineCommit, host and installation digests, generation, stage, operationId and attemptId. It includes only a supporting `evidence.ownerObservation` digest, an advisory, isolated member digests, `authorized: false` and a failureReason. An input error produces a nonzero exit and a stop code. Discard stale, incomplete and mismatched results. Do not submit this partial object as a stage receipt.

Retain queue IDs and progress in the original stores. Never replay an uncertain side effect. Reconcile affected members separately without blocking unrelated recovery. A changed digest records progress and cannot establish queue preservation. Only independent evidence can attest owner authorization, restart recovery, management continuity, accounting and actual business probes. A failed business probe stops expansion. Release artifacts, deployment, a signature or a successful read alone never establish recovery.
