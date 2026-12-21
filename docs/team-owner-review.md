# Owner review for Controller 0.3.65

Use Node 22 or later. This offline helper reads one JSON object from stdin and writes one advisory or a stop reason. It never calls the Controller, signs, locks, authorizes, sends an update or changes a hold. Keep the [maintenance procedure](team-maintenance.md) and the independent owner connection throughout. A summary can be fabricated or replayed. Accept only a live handoff from the actual owner through an independently authenticated channel. Never use a session or an observer as the owner.

## Local owner

1. Match the full Host and installation to the reviewed installation inventory. Isolate local writers, inputs, native starts, schedules and alternate consumers. Check ordinary sessions too. Keep external controls in place until the operator confirms readback. Each Windows and WSL registration requires its own review even on one PC.
2. In a trusted interactive terminal at the trusted checkout, substitute the full Host ID and a fresh review UUID supplied by the independent operator. On macOS, Linux and WSL use a terminal in that installation. On Windows use PowerShell 7.4+ under the installation owner, with the Windows CLI. The same pipeline works on both. Keep stderr on the terminal. Check both commands for errors.

```sh
agent-remote-controller host team-status | node scripts/team-owner-review.mjs local HOST_ID REVIEW_UUID
```

3. Give the operator only the summary and independently confirm the installation, external controls and disposition of other work. Do not save raw output, prompts, signatures or keys. An error, nonempty seat or chain, unavailable live state, interrupted reply or pending work requires manual reconciliation. Keep the hold and use the full procedure. Even empty inventories cannot establish silence or ownership.

The original 0.3.64 and 0.3.65 builds have no local signing challenge. Run the pipeline personally. A refused or unavailable command stops review. Earlier builds without Team status cannot provide this evidence. Do not replace the CLI alone or restart a busy daemon to get a new capability.

With matching CLI and daemon builds that support signed local approval, the owner must already have pinned the public key in the trusted launcher before daemon startup. Confirm the installation, domain, nonce and exact local request on the independent signing device. Respond once to the CLI prompt within its two-minute limit. The review UUID is separate from the signing nonce. Only stdout goes to the helper. Signed and legacy stdout look alike. The helper cannot verify a signature or infer daemon capabilities. Never redirect stderr into the pipeline.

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

Resolve uncertainty by reading the original operation. Never resend to resolve silence. Unexpected generations, cancellations, old receipts, changes between reads and nonempty inventories require manual review. Do not clear history.

### First-load drain on 0.3.56 or 0.3.63

Leave offline installations drained. Only an owner who explicitly accepts interruption can select the [first-load authorization procedure](team-maintenance.md#optional-automatic-admission-for-returning-installations). The helper cannot provide that permission. Generation 1 needs the original whole-Host plan. Verify authorization at generation 2 and operation binding at 3. Revocation, missing approval, unconfirmed operation or a different installation requires reconciliation. Never substitute a pinned upgrade or infer settlement.

Only after automatic completion, use `initial-complete` with the recorded operation and original source, omitting `previous` and `local`. This checks the generation-4 target pin and the Relay's completed installation and operation receipt against both reads. It only compares a historical result. It cannot authorize a pending update, attest to local drain or restore inputs.
