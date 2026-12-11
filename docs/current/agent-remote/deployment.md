# Agents deployment

For a private deployment, start with [Self-hosted deployment](../../self-hosted-deployment.md)
and its independent templates. This runbook also records the existing production
and local Gateway integration topology.

Agents has two independent runtime targets: Cloudflare Workers for the public
service and Node/Docker for an SSH server. Local Docker can run either the Node
entry or the actual Workers/workerd entry. Both use the same hosted Relay core
and the existing Agent Host protocol.

Read [Personal access security](security.md) before upgrading an existing service;
its rollout order and re-login boundary preserve existing device and sharing state.

For a session protocol change, also follow the
[protocol upgrade runbook](../../protocol-upgrade-runbook.md). Establish a verified
upgrade path before replacing the service, publish required Controller packages
before deploying their website path, and preserve management access for old and
offline Hosts. Removing compatibility is a separate rollout after fleet confirmation.

## Production ownership

| Service | Public origin | Owns |
| --- | --- | --- |
| Agents | `https://agents.xianliao.de5.net` | Controller assets, browser-bound login exchange, paired Hosts, connection status, sharing, session bindings and cumulative creation allowance |
| Gateway | `https://token.xianliao.de5.net` | User accounts, login sessions, enabled-user checks and recipient identity resolution |
| Agent Host | Outbound connection to Agents | Native provider sessions, workspace access and execution |

The Agents Worker uses its own SQLite Durable Object namespace. It does not bind
the Gateway's D1, KV or R2 resources. Gateway calls the Agents control endpoint;
it does not keep a second quota or live connection database. Transcripts remain
on Hosts and are streamed through Relay when requested.

Both service origins are Cloudflare **Custom Domains**, so their authenticated
server-to-server fetches work in the same Cloudflare zone. A wildcard Worker
Route is not a drop-in substitute. The configuration uses the exact Agents domain
and disables unrelated preview entrypoints. Cloudflare creates the domain's DNS
record and certificate when the Custom Domain is provisioned. Existing conflicting
DNS records must be resolved explicitly before deployment.

## Configuration

Configure these values on both services:

```dotenv
AGENT_REMOTE_RELAY_URL=https://agents.xianliao.de5.net
AGENT_REMOTE_ISSUER=https://token.xianliao.de5.net
AGENT_REMOTE_SIGNING_SECRET=<same-random-secret-on-both-services>
```

Generate a new secret with `openssl rand -base64 32`; store it in the platform's
secret store or a private environment file. Never commit the value. Issuer and
Relay must be canonical origins, with HTTPS except for explicit loopback testing.
Using another Gateway hostname changes the configured identity authority; it is
not an alias to switch implicitly after pairing users and Hosts.

Gateway's corresponding setup is documented in its
`vnext/docs/agent-remote-relay.md`. Build/deploy that project's integration from
its own checkout. Agents does not import sibling source or workspace packages.

## Cloudflare

Deploy from `main` after `pnpm postmerge` (README, "Merging into main"), so the deployed tree carries a verified
compatibility digest. Build from the Agents worktree with Node 22+ and pnpm 10:

```sh
pnpm install --frozen-lockfile --registry=https://mirrors.cloud.tencent.com/npm/
pnpm build:relay
pnpm --filter @orchardworks/agent-relay-cloudflare run build
pnpm --filter @orchardworks/agent-relay-cloudflare exec wrangler deploy --dry-run
```

The Wrangler configuration owns the `agents.xianliao.de5.net` Custom Domain,
static assets, `RELAY` binding and SQLite migration for `RelayObject`. One stable
`primary` object coordinates the deployment. Callers cannot select another object
or supply a trusted owner identity.

After reviewing the dry-run, configure the shared secret on both applications
and deploy using the respective project workflows. For Agents:

```sh
pnpm --filter @orchardworks/agent-relay-cloudflare exec wrangler secret put AGENT_REMOTE_SIGNING_SECRET
pnpm --filter @orchardworks/agent-relay-cloudflare exec wrangler deploy
```

This deploy does not change while journals are off: `wrangler.jsonc` has no journal binding and no journal variable, so
it never needs the partitions Worker. To enable journals (the Workers worker `agent-remote-control-journals` holds them,
one `JournalPartition` Durable Object per Host), in this order:

1. Dry-run, then deploy the partitions Worker with its migration:
   `wrangler deploy --dry-run --config wrangler.journals.jsonc`, then `wrangler deploy --config wrangler.journals.jsonc`.
   It has no routes, no variables and no secrets.
2. Dry-run the Relay with the binding: `wrangler deploy --dry-run --config wrangler.journals-enabled.jsonc`. That file is
   `wrangler.jsonc` plus the `JOURNALS` binding (`script_name` `agent-remote-control-journals`) and the variable
   `AGENT_REMOTE_JOURNALS=1`; a test keeps it identical to `wrangler.jsonc` apart from those two.
3. Deploy the Relay with it: `wrangler deploy --config wrangler.journals-enabled.jsonc`.

Always deploy the partitions Worker first. Compaction items have a `failed` status: update the Relay and the web bundle before any Controller whose Copilot adapter ends a failed compaction as `failed`, because a Relay that does not know the status rejects the item. Calls between the Workers never change an existing method or field; new ones are
optional or new, and the Relay asks each partition for its `capabilities` and grants nothing it does not report (an
older partition without the method counts as the earliest version). With the variable set but no binding the Relay logs
a configuration error and runs without journals.

### Push notifications

The Relay sends Web Push reminders (an assistant needs you, a turn finished while no page showed it) with a VAPID key
pair (RFC 8292). Its public half is the variable `AGENT_REMOTE_PUSH_PUBLIC_KEY` in `wrangler.jsonc` and
`wrangler.journals-enabled.jsonc`; browsers subscribe with it, and the Relay hands it to the page. Its private half is the
secret `AGENT_REMOTE_PUSH_PRIVATE_KEY`, never a variable. The pair in the configuration was made on 2026-11-22 with
`node scripts/push-keys.mjs --out .runtime/production-agents/push-vapid.json` in the primary checkout (mode 0600,
outside version control); that file holds the private key. Set the secret once, before or with the deploy that
first carries push:

```sh
node -e "process.stdout.write(JSON.parse(require('fs').readFileSync('.runtime/production-agents/push-vapid.json','utf8')).privateKey)" \
  | pnpm --filter @orchardworks/agent-relay-cloudflare exec wrangler secret put AGENT_REMOTE_PUSH_PRIVATE_KEY
pnpm --filter @orchardworks/agent-relay-cloudflare exec wrangler secret list
```

Run the first line from the primary checkout; it pipes the value, so it reaches neither the terminal nor the shell's
history. `wrangler secret list` then names `AGENT_REMOTE_PUSH_PRIVATE_KEY` beside `AGENT_REMOTE_SIGNING_SECRET`. The
Relay signs as its own origin (`https://agents.xianliao.de5.net`); `AGENT_REMOTE_PUSH_SUBJECT` (a `mailto:` or `https:`
URL) overrides that. With the variable set and no secret, the Worker logs `Configuration error: AGENT_REMOTE_PUSH_PUBLIC_KEY
is set but the secret AGENT_REMOTE_PUSH_PRIVATE_KEY is not` once per start and runs without push: Settings then says
notifications are not available on this server. Keep the file: a new pair invalidates every subscription made with the
old one, and each device must then turn "Notify me on this device" on again (a page that finds its subscription made
with another key subscribes again by itself). Back the file up with the signing secret's recovery copy.

Push subscriptions live in the Relay state's header record as an optional field, which an older Worker keeps unread, so
a rollback past this release keeps them and reads the state as before.

Gateway keeps its existing route and resources; set its secret using Wrangler
from `vnext/apps/platform-cloudflare`. Deploy the reviewed Gateway integration
separately. Do not reset or copy its production database for this integration.

Validate production `/health`, login redirect/cookies, Host registration, sharing,
Controller streams and reconnect over the public TLS domain. A successful local
workerd test or deployment dry-run does not establish public DNS/TLS readiness.

### How a deploy reaches the Relay Durable Object

A deploy replaces the Worker at once, but a Durable Object instance that is already running keeps its old code until
Cloudflare resets it. What decides when is the code update strategy (`durable_objects.code_update_strategy` in the Wrangler
config). The default is `deferred` with `max_delay` 300 seconds: the object is given up to five minutes to hibernate and is
reset only then. The Relay object never hibernates. It accepts its WebSockets with the standard `server.accept()` (not the
Hibernation API), keeps them open for every Controller and browser, and holds alarms and timers, so it is still active when
the deadline arrives; the old code therefore served every connection for the full five minutes after each deploy, and the
`relay_started` diagnostics entry of the new `workerVersionId` appeared only after that reset. The same default applies to the
journal partitions.

All six Wrangler configs (the two Workers, in the repository and in `deploy/self-hosted`) set `"mode": "immediate"`, so the
update is applied when the deploy completes. The object is reset, its WebSockets are terminated (Cloudflare closes the connections of a shut-down object; clients see an abnormal close) and
Controllers and pages reconnect with their ordinary backoff: the Controller uplink treats every close code except 1008 as a
reason to reconnect, and the page treats every close of a Relay socket as temporary. No state is lost, because the Relay
commits its state to the object's SQLite storage with the write that changes it, and a reset loses only memory; the same reset
happened before, five minutes later. `wrangler` 4.141.0 is the first release that knows the key (its config schema lacks the key in 4.140.0 and older), so the pinned
version is 4.141.0 or newer. A test reads each config through the installed Wrangler and expects
the strategy. Expected wait for `scripts/deploy-readiness.mjs` after a deploy: the reconnect backoff of a Controller, seconds
rather than minutes. If a deploy shows the old version for longer, check that the deploy printed no unknown-key warning. That the strategy
of the same deploy applies to the update that deploy carries is documented as a deploy-time setting (it also exists as
`wrangler deploy --durable-objects-code-update-mode`) and is confirmed by the first production deploy that carries it.

Before activating Controllers that advertise new uplink fields, verify the running
Durable Object as well as the Worker deployment and static assets. Cloudflare
propagates Worker and Durable Object code independently. A successful deployment
and matching website asset hashes can coexist with an old Relay instance that
rejects the new registration envelope. On the machine of an already registered Host, run
`node scripts/deploy-readiness.mjs --version <workerVersionId> --deployed-at <deploy time, ISO>`
(`--deadline-seconds`, default 600, `--interval-seconds`, default 10). It reads the installed
`agent-remote-controller diagnostics --source server --since <deploy time>` repeatedly, never writes,
and succeeds when an entry written after the deploy names the deployed `workerVersionId`; the release
notes record the entry it printed. At the deadline it exits 1 and says what it saw: fresh entries still
on the previous version (the Durable Object has not switched yet), only entries older than the deploy,
or nothing. Entries older than the deploy are never readiness evidence. Meanwhile a page of either
release can meet the other release's Relay: the session wire stays compatible both ways by the release
skew rule of S3 (`seams.md`), whose seam test plays the decoders of the release in production
(`agent-remote-seams/tests/S3/fixtures/release-<commit>.json`); record that fixture again from the new
release once it is in production. Keep the existing Controller running until this check passes;
if an attempted upgrade rolls back, verify Relay readiness before retrying.
See [Cloudflare code updates](https://developers.cloudflare.com/durable-objects/platform/known-issues/#code-updates).

## Local Docker

First build the selected Gateway worktree's image without replacing an existing
Gateway container. Run from that checkout:

```sh
docker compose --project-name arc-gateway-runtime \
  -f docker-compose.vnext.yml build gateway-vnext
```

Then run from the Agents worktree, selecting one runtime:

```sh
pnpm relay:local up --runtime node \
  --gateway-image arc-gateway-runtime-gateway-vnext --build
# Or, independently:
pnpm relay:local up --runtime workers \
  --gateway-image arc-gateway-runtime-gateway-vnext --build
```

`--build` builds the Controller/Relay artifacts before building the runtime image.
Workers uses pinned Wrangler with local workerd and local Durable Object storage;
it does not use a remote Cloudflare binding. Providers/CLI agents are not installed
in either Relay image.

The local Workers image installs its pinned toolchain through the Tencent npm
proxy by default. Set `AGENT_REMOTE_NPM_REGISTRY` to select another public package
registry for the Compose build. This only affects dependency installation in the
image; it does not change global npm settings or the Gateway/Relay runtime origins.
For direct Docker builds, pass `--build-arg NPM_REGISTRY=https://mirrors.cloud.tencent.com/npm/`.

The launcher chooses free loopback ports and saves each runtime's origins and
random shared secret in private `.runtime/relay-<runtime>/` files. Subsequent runs
reuse those ports and the saved Compose project identity. New project names include
a checkout-specific suffix so another worktree cannot replace or stop this stack.
Do not copy a running stack's private settings into another checkout. Existing
saved project names are preserved for continuity. Optional `--gateway-port` and `--relay-port` select the ports
on first launch. Changing saved origins requires an explicit state migration or
reset; the launcher rejects an implicit change.

Gateway and Relay share a Docker network namespace, allowing the browser and
both services to use exactly the same loopback origins. Both published ports
bind to `127.0.0.1`. Each profile has independent Gateway/Relay data volumes.
Configure local Google OAuth if you want to sign in interactively; the ordinary
launcher does not create test accounts or enable a development auth bypass.

After both services are healthy the launcher prints Gateway and Controller URLs.
Manage a saved stack with:

```sh
pnpm relay:local status --runtime workers
pnpm relay:local down --runtime workers
```

`down` preserves data volumes. It affects only that named local stack.

## SSH Docker

Build the production Node target after `pnpm build:relay`:

```sh
docker build --target node -t agent-remote-control:local .
```

Transfer the image through your chosen registry or `docker save` / `docker load`.
On the SSH server, copy `deploy/compose.ssh.yaml` and create a private environment
file based on `deploy/relay.env.example`. Set `AGENT_REMOTE_IMAGE` to the exact
transferred image tag, then:

```sh
docker compose --project-name agents --file deploy/compose.ssh.yaml \
  --env-file /private/path/agents.env up -d --wait
```

Terminate TLS at the server ingress and forward the complete Agents origin to
`127.0.0.1:5910`, including WebSocket upgrades. Preserve the browser's Origin
header. Back up the named state volume while the Relay is stopped. Only one
Node process may own the state directory. Do not mount it into multiple replicas
or place it on a network filesystem as a substitute for coordination.

Node uses an OS advisory lock held for the process lifetime, so an abrupt process
or container exit releases ownership without relying on reusable PIDs. Linux
requires `/usr/bin/flock` (verified by the image build); direct macOS execution
requires `/usr/bin/python3` with `fcntl`. A missing locking tool fails startup.
Stop the previous Relay before upgrading from a version that used PID lockfiles;
the old and new locking schemes must not run concurrently on one state directory.
Do not delete a lockfile while a Relay is running.

The CFW and SSH targets have independent devices, cookies and state. Selecting
SSH is an alternative deployment, not an automatic replica of the CFW service.
An origin must route to exactly one chosen state authority.

## Regression matrix without provider CLIs

The browser contract uses a real Gateway with an isolated SQLite database,
scripted WebSocket Hosts and Chromium. It does not execute native provider CLIs.
Build both runtime artifacts and the Gateway test image first, then run from
Agents:

```sh
AGENT_REMOTE_GATEWAY_CHECKOUT=/absolute/path/to/gateway-worktree \
  AGENT_REMOTE_TEST_RUNTIME=node pnpm test:gateway-relay
AGENT_REMOTE_GATEWAY_CHECKOUT=/absolute/path/to/gateway-worktree \
  AGENT_REMOTE_TEST_RUNTIME=workers pnpm test:gateway-relay
```

To run the same contract inside Docker, additionally set
`AGENT_REMOTE_TEST_DOCKER=1` and
`AGENT_REMOTE_GATEWAY_IMAGE=arc-gateway-runtime-gateway-vnext`.
The harness uses `deploy/compose.test.yaml`, an explicitly selected test-only
Gateway entry with temporary Alice/Bob identities. It never uses production user
data or OAuth credentials. Test stacks get unique names, free loopback ports and
volumes which the harness removes on completion. The regular local launcher
does not apply this override.

Every run has an outer deadline and bounded startup/HTTP/browser operations.
The restart scenario kills the Relay with SIGKILL and replaces its process or
container while preserving its data, exercising recovery without graceful cleanup.
Evidence records identify the runtime and screenshot location. A Node-only run
cannot certify Workers behavior, and neither can certify provider-native SDKs.

## Capacity and recovery boundaries

- One stable Durable Object coordinates all tenants in a CFW deployment. It avoids
  competing edge-isolate copies of authorization and quota state. This version
  does not claim horizontal scaling beyond one coordinator's limits.
- Workers uses standard native WebSockets. Active sockets keep the object active;
  this version does not implement hibernation or promise its cost savings.
- Persisted state includes device hashes, login challenges, consumed service
  proofs, sessions, sharing, bindings and creation reservations. Live sockets and
  transcripts are not persisted. Restarted Hosts appear offline until reconnect.
- Grant and quota changes must commit before success or native create dispatch.
  Unknown creation outcomes retain allowance after restart, preventing automatic
  duplicate native creation. Storage failure closes access instead of publishing
  uncommitted permissions.
- Gateway authority renews every 60 seconds with a maximum 120-second lease.
  Request/frame checks enforce expiry even if an alarm is delayed. A failed
  authority check cannot prolong access.
- Browser authorization is checked when an HTTP request is admitted. An already
  pending Host catalog/snapshot RPC does not recheck the browser lease before
  returning its result. This existing behavior means logout/expiry is not a
  cancellation guarantee for admitted HTTP requests; active stream revocation
  and checks on subsequent requests remain enforced.
- Node snapshots remain signed and bound to the configured secret and origins.
  DO records also validate the configuration binding. Secret rotation or origin
  changes require an explicit migration/reset; neither silently starts empty.
- The coordinator keeps the Relay state as one deeply frozen tree and changes it
  copy-on-write, so a commit copies, validates, measures and encodes only the
  records it changes and the headers that list them; every other record reuses
  its encoding. A start still decodes, validates and encodes the complete
  snapshot. Each record cache is checked against a complete encoding every 500
  commits; a difference is logged as `relay_state_cache_mismatch` and the
  complete encoding is used.
- Every part of the Relay state has a bound of its own: counts for sessions,
  credentials, Hosts, bindings, stars and the like, and for Teams their number
  (1,024 per account) and size (2 MiB each). Team changes may also not grow the
  whole state beyond 16 MiB of encoded records (`RELAY_STATE_BYTES`), which the
  runtime holds about three times over in memory; above 12 MiB they remove the
  account's idle support groups. The bound is shared: one account's Teams can
  leave others less room, until accounts move to their own objects.
- The Worker log (`wrangler tail`) receives one `relay_state_commits` line per
  minute with commits: their number, the snapshot's records and bytes, the
  records encoded and written, and durations; the first line also reports what
  loading the snapshot took. The lines carry no account, session or content data.
  The Workers clock advances only at I/O, so a commit's duration includes its
  write but its CPU steps may read as zero. Attaching `wrangler tail` restarts
  the Relay's object, which closes every Controller and page at once (O76): tail
  production only when a restart is acceptable, and prefer Workers analytics
  (`durableObjectsPeriodicGroups`, `durableObjectsInvocationsAdaptiveGroups`)
  for CPU, errors and invocation times.

Cloud-only acceptance still includes DNS/TLS, actual account routing, deployment
replacement/reconnect and realistic coordinator load. Record those results before
claiming the public deployment is ready for use.

References: [Cloudflare Custom Domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/),
[SQLite Durable Object storage](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/).

### Workers transport measurement

The native Workers WebSocket API does not expose `bufferedAmount`, and `send`
returns no completion promise (confirmed in local workerd). Node retains its
measured per-socket send-queue cutoff. Workers enforces the shared application
frame limits, command-buffer bounds and stream admission limits, but cannot claim
the same cutoff for its internal outgoing queue. It reports the measurement as
unavailable, not as an empty queue. Slow-peer memory behavior remains part of
production load acceptance; no additional acknowledgement wire protocol is added.
Incoming frames are assembled by workerd before application size validation.

## Verified local acceptance

The 2026-09-14 implementation was exercised with real Gateway SQLite identities,
scripted Host WebSockets, and Chromium against Node, Node Docker, Workers/workerd,
and Workers Docker. The contracts verify login, selected/shared Hosts, per-user
catalogs, cumulative creation allowance, idempotent retry, unknown reservations,
revocation, logout and SIGKILL recovery using the same retained state.

Focused regression includes 31 portable-core tests, 43 Node HTTP/WS and state
adapter tests, and 7 real workerd scenarios. Workers scenarios additionally cover
atomic SQL rollback, persisted configuration fingerprints, alarm renewal and
storage-failure recovery, frame limits and registration deadlines. Gateway's local
CI passed 3593 tests with one existing skip, plus type checks, lint, UI build and
Cloudflare dry-run. No provider CLI or production identity was used for these
runtime contracts.

The final ARC workspace build and type checks passed. The workspace regression
passed 1479 tests with six skips while excluding native CLI test entrypoints:

```sh
pnpm -r run test --hookTimeout=30000 \
  --exclude '**/*.local.test.ts' --exclude '**/codex-host-process.test.ts'
```

Run that command with an outer process deadline (540 seconds for this acceptance).
Compatibility metadata was regenerated and verified after the final test-script
change. The complete runtime diff and the final packaging adjustments passed
independent review; the admitted-HTTP authorization boundary above predates this
runtime extraction and is retained explicitly.

This evidence does not constitute an actual Cloudflare or SSH deployment. Public
DNS/TLS, the production login account, deployment replacement, and realistic
streaming load remain deployment acceptance checks. The worktrees do not modify
or replace existing local service stacks when running the isolated contracts.

## Production deployment: 2026-09-14

The independent `agent-remote-control` Worker is deployed on the Custom Domain
`agents.xianliao.de5.net`, version `f96ce501-084b-4828-a7f9-2bb993d019b2`.
It owns its `RELAY` SQLite Durable Object namespace and Controller assets.
The paired `copilot-gateway-vnext` Worker is enabled at `token.xianliao.de5.net`,
version `31469215-d142-4a33-802e-219fe9937fe8` (Gateway commit `3dd3661c`).
Existing Gateway D1, KV, R2 and OAuth bindings were retained; no D1 migrations
were pending and no production test users were created.

Both versions received the same generated signing secret using Wrangler's
`--secrets-file` deployment option. A private recovery copy is retained at
`.runtime/production-agents/secret.json` in the primary Agents checkout, mode
0600, outside version control. Back it up securely; do not regenerate it when
rebuilding, redeploying or removing a development worktree. Existing durable
state is bound to this secret and the configured origins.

Public smoke checks passed for HTTPS, both health endpoints, Controller assets,
the Gateway authentication marker, the browser-bound login redirect and Secure
HttpOnly challenge cookie. Gateway reports `enabled: true`. Unauthenticated Host
access returns 401 and missing assets return 404. Both services accept their
correct service proof type and reject invalid proofs; Relay also rejects replay
of a consumed control proof. Gateway continues rejecting invalid inference API
keys. These checks do not claim a completed production user login, paired Host,
native provider invocation, replacement/reconnect test or load acceptance.

Gateway's Relay fetch was additionally adapted to Workers' supported manual
redirect mode. Its complete CI passed 3594 tests with one existing skip. A real
local Gateway workerd instance with D1 sessions verified successful control
requests and refusal of all five redirect statuses without forwarding credentials.

For first use, open `https://agents.xianliao.de5.net`, sign in through the existing
Gateway account, and create a Host pairing invitation in Controller. Use that
invitation's connection details with Agent Host. No separate Agents account,
Google OAuth application or manually created Durable Object is required.

## Local previews and Markdown resources

See [local previews](local-previews.md) for same-origin preview paths and the optional separate hostname, HTTP/SSE/WebSocket transport, Controller registration lifecycle, and session-scoped Markdown image loading.
