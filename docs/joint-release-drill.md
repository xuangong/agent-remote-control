# Joint isolated release rehearsal

Use a POSIX checkout, Node 24, OpenSSL, Codex 0.179.0 and the
[Node selection instructions](owner-release.md#isolated-acceptance-drill).
Run from the joint tree with its frozen dependencies installed. Set TREE64 to
the absolute path of a clean, independently built 0.3.64 checkout at
3856d5e7342eb9a96cd527b6d67c86ee7d0859bc. Build that tree's Codex provider
using the [historical tree instructions](codex-business-gate.md#isolated-reproduction).
The harness imports that built provider, so use a trusted checkout.
Build the joint tree if its current artifacts do not exist yet.

```sh
pnpm --filter '@orchardworks/agent-relay-node...' --workspace-concurrency=2 run build
pnpm --filter '@orchardworks/agent-remote-controller...' --workspace-concurrency=2 run build
```

Use a temporary home and the selected Node and Codex binaries on PATH.

```sh
test "$(git -C "$TREE64" rev-parse HEAD)" = 3856d5e7342eb9a96cd527b6d67c86ee7d0859bc &&
test -z "$(git -C "$TREE64" status --porcelain)" &&
env -i PATH="$PATH" HOME="$(mktemp -d)" TREE64="$TREE64" \
  timeout 230 node --test --test-timeout=120000 scripts/joint-release-drill.mjs
```

Expect two passing scenarios. Both interrupt the HTTP and WebSocket path,
stop both Controller runtimes and the Relay, delete the disposable public file,
kill the CLI after the updater persists its intent, and read its journal with
a new process. The independent owner channel uses a private Unix socket.
Missing approval must leave the target offline. Missing reconciliation must
block expansion even after repair. An intentionally unavailable business
observation must leave installation counts at [1, 0].

1. The reverse path checks a cold attach with the retained read-only handle,
   drains and fences through the actual maintenance routes, reconnects the
   baseline identity and opens generation 7. The 0.3.64 provider resumes the
   original native thread and verifies a new message and Team result. No
   second install occurs.
2. The forward path resumes the first existing thread, pauses for the owner,
   then handles the second installation's initial drain. Both open at
   generation 4 with one installation each. The final challenge uses another
   pre-existing thread on the last installation. A Team may still own the
   first thread, so the drill never takes it over.

## Scope of the evidence

[Owner provisioning](owner-key.md) and [signed observations](owner-restart-evidence.md)
use temporary independent test keys. The candidate CLI checks the public file
before first dispatch. Test authorities use separate keys within the harness.
The actual local command checks a single-use signature. A protected operation
on each restarted Controller and the independent recovery path are required.
The CLI remains available without a notification subscriber. A separate
disconnected Relay outbox is persisted and reloaded. Its waiting and disputed
records retain IDs, progress and poll eligibility. This checks preservation
and isolation. The [business continuity rehearsal](codex-business-gate.md)
separately checks delivery on reconnect.

The endpoints use loopback and mutual TLS. The Codex binary, history,
provider switch, Team calls, Controller updater and Relay holds are exercised.
The Responses endpoint is scripted. The release manifest, package installation,
launcher acknowledgement and test authority are controlled by the harness.
The protected Controller and Relay code stays current throughout, including
during rollback. No OS package or service is replaced. The release record
and observer archive are disposable. Keep production paused. Foreground
process restarts on macOS and Linux cannot certify systemd user services,
launchd, Windows startup, actual login, reboot or production authority.

For the individual checks see [maintenance](maintenance-rollout.md#loopback-acceptance)
and [native ownership](owner-key.md#native-rehearsal). Tests using generated
observations are transport and refusal tests only. Never submit rehearsal
records to authorize a deployment.
