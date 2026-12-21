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

For owner-release v1, call `businessProbe(request, observe, retain)` from
`scripts/lib/business-probe.mjs` during verify, restored or final. The reviewed
driver authenticates live observations and checks the request against its
independent registration and generation. Return those fields as `binding`,
the actual `revision`, and the six observation groups in the module test.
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
