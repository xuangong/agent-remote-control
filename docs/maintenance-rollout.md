# Per-installation maintenance

Use [independent release control](owner-release.md) with the reviewed registration
binding installed in both protected builds. For ordinary releases the executor starts all eligible
installations concurrently and polls offline preflights until reconnect.
Each installation has a separate journal cursor. Bind the same reviewed risk
classification in the owner and driver plans. Guarded releases retain ordered
admission and check earlier installations before proceeding. Never invoke a mutation from an untrusted request. The cursor
and the owner's independently authenticated driver are both required. No
production transport, deployment or credential is included.

## Driver contract

Bundle scripts/lib/maintenance-rollout.mjs into the pinned driver. Bind the
immutable owner plan and the exact targetVersion. Extend each Host row in that
private copy with baselineVersion, progress and, for a reviewed generation 1
whole-Host drain only, explicit acceptInterruption. Record a complete independent
inventory before admission. Use SHA-256 of JSON.stringify([id]) for Host and
installation. Compare published and installed build provenance separately.

Call maintenanceStage(plan, request, ports) for maintain, verify and final.
Pass its receipt directly to the journal. Supply the following authenticated
ports with bounded deadlines. Retain the exact reports behind evidence digests
privately. Never include raw accounts, tokens or message contents.

* read(host) joins fresh owner maintenance GET with independently verified
  host and installation digests, online, live {version, revision}, progress.
  inventory() repeats that join over the complete fleet, including offline
  registrations. Never substitute cached preflight data.
* once(request, observed, body) rechecks active authority, exclusive ownership,
  expected registration, generation, release, source and reviewed manifest at
  dispatch. Refuse stale or uncertain writes. Persist intent before dispatch.
  Send action bodies to the owner Team maintenance route and version plus
  operationId to the owner controller-update route. Never retry on timeout.
  The Relay operation ID is a stable digest of release, Host, generation, source
  and target, independent of the owner command attempt. Await a bounded
  observation of completion or report uncertainty. Ordinary updates to an
  open pin use the protected pendingUpdate path. Generation 1 uses the
  first-load approval path. An unrelated drain or fence requires owner review.
* probe(request) runs fresh business probes and echoes the bound request with
  failureReason and the owner contract's evidence digests. A failed probe blocks acceptance for its installation. Final rereads all pins, generations, receipts and seat holds.
* reconciliation(request) supplies fresh ownerAuthorized and quiescent proof
  for reconcileApplied(plan, request, ports). This read-only path can only
  attest a completed forward operation. Unknown effects remain isolated.
  Resolve absence and rollback independently. Only explicit owner recovery
  may call withdraw(plan, request, ports). Withdrawal preserves a first drain
  or the old pin and never cancels an installation already in flight.

Progress is cumulative metadata including archived receipts. Each original
logical delivery has a stable digest id, monotonic sequence, cumulative logical
dispatches and boolean uncertain. Mark uncertain effects isolated before
proceeding. Never replay them. Preserve failed notifications, undelivered work
and pending acknowledgements without waiting for them. Compare complete rows
including newly observed work at the next checkpoint. A lost ID, regression
or duplicate dispatch fails preservation. Keep transport retries separate from
logical dispatch counts.

## Evidence boundaries

The 0.3.65 release commit 689462ec3 only binds first-drain approvals. A synthetic
0.3.64 source (3856d5e73) advancing to 0.3.65 with a prior open pin retained
the source revision and reported fenced true at starting generations 2 and 4.
The same isolated in-memory Relay drill using 2cacd2f3b advanced both pins on a
matching fresh success. Both builds admitted generation 1. These observations
establish the mechanism only. Production per-installation revisions, receipts,
queue progress and business recovery remain unverified. Never clear a pin on
this basis. Follow [reviewed legacy reconciliation](team-maintenance.md) only
with independent current evidence and explicit authority.

Run the synthetic cursor and adapter tests with Node 24.

```sh
timeout 15 node --test --test-timeout=1000 scripts/lib/maintenance-rollout.test.mjs scripts/lib/owner-release.test.mjs
```

## Loopback acceptance

Build the Node Relay and its dependencies once in an isolated checkout.
Use a fresh temporary home and a free loopback port, with no account,
native provider registration or external release service.

```sh
pnpm --filter '@orchardworks/agent-relay-node...' --workspace-concurrency=2 run build
env -i PATH="$PATH" HOME="$(mktemp -d)" AGENT_HOST_CODEX_ONLY=1 \
  timeout 25 node --test --test-timeout=15000 scripts/maintenance-rollout-drill.mjs
```

This drill starts two createAgentHost Controllers and createRemoteHostBroker,
uses HTTP and WebSocket for updates and maintenance, saves Relay state in memory,
and restarts both runtimes after each interrupted update. Real Controller
updaters persist status in temporary directories. The simulated launcher
withholds success until the reconnected pin is observed fenced or the initial
drain remains active. A matching success then opens generation 4. In the guarded case an injected
resume rejection leaves install counts at [1, 0]. Passing the retry pauses
before the second machine. Explicit resume and reconciliation complete at
[1, 1]. The ordinary case requires both Controllers to reach their restart
callbacks before either update returns. Losing both receipts leaves two
independent reconciliation requests with exactly one install each.
The installer, launcher acknowledgement, release manifest, progress,
preflight and business probe results are fixtures. This drill exercises the
maintenance transport and gate decisions. It cannot certify package installation,
real user sessions, independent recovery authority or a live release.
