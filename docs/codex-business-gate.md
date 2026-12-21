# Codex continuity and release evidence

The release decision for the isolated December 21 rehearsal is **stop expansion**.
[Machine-readable observations](superpowers/evidence/2026-12-21-codex-business.json)
record two independent scenarios. All IDs are disposable. Health was HTTP 200
on each stack. No production registration, session, model account or deployment
participated.

## Recovery boundary

Codex can persist the profile name `agent-remote` while its definition exists
only in the starting thread's overrides. A handle with only a native ID cannot
establish the old write scope. Both published builds rejected that handle on
Codex 0.179.0. The candidate retries one configuration rejection on the same
thread, scoped to that name and native invalid-request code, when no explicit
Host sandbox/profile already applied. It asks for read-only access with no
approvals and uses only the current Host's approved socket policy. Without
verified socket support the sandbox must report network disabled. The response
must confirm the same thread, read-only sandbox and expected policy. The handle
retains read-only access and permission commands stay locked. An unknown
previous workspace-write scope consequently loses writes. Never infer write
access from the profile name or edit a user's global configuration.

Rolling back the binary alone reproduced rejection with an ID-only handle.
A rollback retaining the recovered read-only handle succeeded. Do not authorize
an ID-only rollback on these observations. A live recovery must independently
prove the appropriate handle survives a cold attach.

## Isolated reproduction

Use Node 24, a macOS Codex installation and three dedicated clean worktrees.
Build the Controller and Devbox in each historical tree with
`pnpm --filter @orchardworks/agent-remote-controller... run build` and
`pnpm build:devbox`. Build the candidate provider with
`pnpm --filter @orchardworks/agent-provider-codex... build`. Verify each source
revision independently and use clean builds. Run from the candidate tree with
the two historical checkout paths as arguments.

```sh
timeout 160 node scripts/local/business-rehearsal.mjs "$TREE64" "$TREE65"
timeout 55 node scripts/local/codex-profile-rehearsal.mjs "$TREE64" "$TREE65"
timeout 10 node --test --test-timeout=1000 scripts/lib/business-probe.test.mjs
pnpm test:unit agent-controller session-outbox.test.ts
pnpm test:unit agent-provider-codex session-access.test.ts
```

The first drill restarts the real Devbox Relay, Controller and shared Codex on
one disposable installation through 64 → 65 → 64. During each offline interval
the Relay accepts a synthetic queued message. The next build must deliver that
specific probe once, answer a new message on the original thread, preserve
ordered history, and finish a new Team dispatch with its expected result while
keeping old task IDs and results. A scripted loopback Responses endpoint
provides deterministic answers. The second drill isolates the permission edge
using the real native app-server and provider builds. Its zero exit means the
regression and recovery behaved as expected, including the expected refusals.
The two drills do not establish that a production rollout succeeded.

## Independent owner driver

For owner-release v1, call `authenticatedBusinessProbe(request, options)` from
`scripts/lib/business-observer.mjs` during verify, restored or final. Use only
the authenticated entry point for the driver. The underlying businessProbe
function performs the six content checks and has no authentication authority.
Use approved synthetic read-only sessions. Collect network blocking evidence
independently of the native proxy's enabled flag. Capture history as ordered
entry identities including content digests. Supply queue snapshots keyed by
original delivery and operation IDs including settled receipts and quarantined
unknowns. The normalized progress counter must never regress. Keep pending
notifications outside the decision. An uncertain side effect stays isolated.
A fresh challenge must receive exactly one reply and a matching Team result.

The driver's `retain(sha256, bytes)` persists each exact report before resolving
or throws. Propagate failureReason, merge the six business digests with separately
verified binding, open and accounting evidence, and include fleet for final.
A partial receipt cannot advance owner-release. The local drills use generation
zero and a disposable identity. They cannot supply fresh owner authorization
or substitute for an authenticated target collector.

### Authenticated transport

Provision the independent observer and owner separately. The driver options
are `{ identity, hostname, port, plan, retain }`. The observer process constructs
`businessObserver({ identity, journal, approved, registration, collect })` and
listens on the operator-selected management interface. Both identities have
their own PEM cert and key and an independently pinned peer leaf in `peer`.
Use dedicated, mutually trusted leaf certificates with the appropriate TLS
roles and the server name in its SAN. Keep the endpoint, certificates and
private SQLite path outside the release request and outside the Controller
account. TLS 1.3, mutual authentication, normal hostname checks, exact peer
fingerprints and a single fixed POST route bind each connection. No component
here grants maintenance, recovery or release authority.

The two operators independently retrieve the approved plan for this attempt.
The observer's approved function reads its current copy before and after
collection. The plan contains the exact v1 request, approvedAt (epoch ms),
mode, openGeneration and session (SHA-256 of the UTF-8 JSON array containing
the approved synthetic session ID). The request generation identifies the
starting maintenance operation. Use the separately reviewed open generation
for live reads. The registration function must independently read and return
exactly host and installation digests, revision, generation, phase, fenced,
online, session and mode. Read twice from current authority. Refuse stale or
incomplete registration inside that function. Only mode `live` on the reviewed
plan, registration and runtime can produce evidence. Never configure a test
identity or scripted model as live. A trusted observer is responsible for
checking runtime provenance. TLS establishes the peer identity only.

A fresh random challenge and a 45 second window cover acquisition. Synchronize
the clocks. The observer stores a unique nonce and attempt/stage pair before
the first target read. Preserve this private database across restarts. Allow
a single writer scope per installation. A dropped answer consumes its attempt.
Do not retry a disputed dispatch. Reconcile its original operation independently
before any fresh attempt. The reports include the pinned source fingerprint,
registration, times and nonce. Unauthenticated, expired or simulated responses
cannot produce business evidence.

### Probe-only source

Use `codexBusinessSource({ sessionId, historyPrefix, allowedSockets, ports })`
from `scripts/lib/codex-business-source.mjs` as collect. Provision a dedicated
isolated session before the transition. Capture its ordered historyPrefix as
SHA-256 digests of UTF-8 JSON arrays [id, turnId, role, text]. Bind the ports
to that session only. Each accepts an AbortSignal last. The read ports return
complete chronological history, queue rows including receipts, and Team tasks.
The resume port returns native sessionId, revision, mode, provider, resumed,
sandbox, mutable, networkBlocked, approval and verified socket paths. The
source refuses unsafe resumes before sending. The send and dispatch ports
accept { operationId, challenge }, each in its own idempotency namespace.
Wait for the exact challenge reply and completed Team result before returning.
Dispatch returns the Team ID as id. Respect cancellation and use bounded reads.
The source compares the new user/assistant turn, task source, operation,
outcome and result against independent history and Team reads. Only digests
of history, socket paths and native IDs leave the source. The owner must
provide the reviewed live port adapters. The local fixtures are excluded.

Run `timeout 30 node --test --test-timeout=20000 scripts/business-observer-drill.mjs`
on Node 24 with OpenSSL. Temporary identities exercise both ends over real
loopback HTTPS. The drill injects test observations in memory, checks wrong
peer, stale plan, changed installation and generation, simulation, concurrent
duplicates and replay across a server restart, then discards all identities
and observations. It emits no usable receipt. This drill cannot authorize
expansion or verify any live target.
