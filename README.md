# Agent Remote Control

**Your team of AI bots, on your own computers, in one app on your phone and desktop.**

Agent Remote Control turns the coding agents you already use — Claude Code, Codex, GitHub Copilot, OpenCode and pi — into bots you
talk to like contacts. They run on your own machines, in your own folders, with your own subscriptions; the app organises them:
who does what, what runs while you are away, what it costs, and what needs you.

**Read the guide:** [English](docs/guide.md) · [中文](docs/guide.zh.md) — what it is, how to set it up, and how to use it, step by step with screenshots.

[Highlights](#highlights) · [Try the Devbox](#local-devbox) · [Private deployment](#private-deployment) · [Install Controller](#install-controller) · [Pair a Host](#pair-controller-with-your-site)

<table>
<tr>
<td valign="top"><img src="docs/images/guide/desktop-workbench.png" width="560" alt="Desktop: a bot workbench with the bot's conversation, a work session whose goal is done, and the ledger"></td>
<td valign="top"><img src="docs/images/guide/phone-chats.png" width="190" alt="Phone: Chats with the primary bot and its staff"></td>
</tr>
</table>

## Highlights

- **Your machines, your agents.** A small Controller on each computer (macOS, Linux, Windows) runs the real CLIs where your projects
  live. Bots pick the computer and folder that fit the job.
- **Bots that organise themselves.** A bot keeps one conversation with you, a ledger of the work it handed out, and a team page. It
  recruits bots for lasting jobs — each introduces itself when ready — and does heavy work in **work sessions** it opens, sends more
  work, sets goals on and ends, so its own conversation stays short.
- **Work that continues without you, within a budget.** Routines run on a schedule or a webhook; goals keep a work session going until
  a condition holds. Unattended work is priced per model (input, cache write, cache read, output) and stops at your caps.
- **A primary bot that briefs you.** Mark one bot primary; it reads every bot's ledger, goals and spend, and can send you a briefing
  every morning.
- **Shared memory and skills.** "Remember that I prefer short answers" reaches every bot; a method saved as a skill is reused by every
  bot and loaded natively by Claude Code and Codex.
- **Native on every screen.** Install it from Safari (Add to Home Screen) or Chrome/Edge. It opens instantly from the device, shows
  your chats offline, keeps your place, and does not jump. Workbenches put a bot, its work sessions and its ledger side by side.
- **From the terminal too.** `agent-remote-controller` does what the app does; `session link --here --bot … --qr` hands a terminal
  session to the app with a QR code.
- **Self-hosted, in control.** Run the site on Cloudflare Workers or Docker. Approvals per chain and folder, an audit of every chain of
  bot work, pauses, budgets, and **Update all** for every computer's Controller.

<table>
<tr>
<td valign="top"><img src="docs/images/guide/desktop-sub-sessions.png" width="560" alt="Desktop: a bot's work sessions listed by state"></td>
<td valign="top"><img src="docs/images/guide/phone-team-page.png" width="190" alt="Phone: the team page pinned at the top of the chief's conversation"></td>
</tr>
<tr>
<td valign="top"><img src="docs/images/guide/desktop-unattended.png" width="560" alt="Desktop: Unattended work settings with caps, usage by bot and the price table"></td>
<td valign="top"><img src="docs/images/guide/phone-routines.png" width="190" alt="Phone: a bot's routines with next run, Test and Pause"></td>
</tr>
</table>

To try the full product on one machine, start with the [Local Devbox](#local-devbox). For your own site and several computers, follow
[Private deployment](#private-deployment), then install and pair the Controller on each machine. What a bot can do depends on its
agent and the computer's advertised capabilities; the [guide](docs/guide.md#limits-worth-knowing) lists the limits.

## Local Devbox

Run the complete product in one Docker container for a local trial or to try a change before deployment. It contains the full website,
the Relay, an automatically paired Controller, and Codex, Claude Code, Copilot and OpenCode. It runs the ordinary product, not a
diagnostic build.

From the source checkout you want to try:

```sh
docker compose -p arc-devbox -f deploy/devbox/compose.yaml up -d --build
```

Open **http://localhost:5910**. Sign-in is skipped for a fixed local user and the Controller pairs itself; no Google account or main
site is needed. Sign in to each agent's own CLI (or give it model credentials) before you use it; the website opens without them. The
port is published on host loopback only. Docker volumes keep state, native profiles, sessions and the workspace across restarts and
rebuilds. [Devbox setup and usage](docs/devbox.md) covers provider login, other ports, workspace mounts, logs and rebuilds.

Without Docker, `pnpm local up` runs the same product from a checkout on macOS or Linux with a development Controller that uses your
installed agents ([local development](docs/local-development.md)).

## Private deployment

Host the website and Relay yourself, then install **Agent Remote Controller** on each computer that runs your agents. Agent CLIs, their
credentials, sessions and project folders stay on those computers; the Relay never runs them.

1. Choose an [authentication](#configure-authentication) mode.
2. Deploy with [Docker](#deploy-with-docker) or [Cloudflare Workers](#deploy-with-cloudflare-workers).
3. [Install the Controller](#install-controller) and [pair it](#pair-controller-with-your-site).
4. [Keep the data](#keep-data-across-upgrades) across upgrades.

Runtime and sign-in are independent choices, and the full operator guide is [Self-hosted deployment](docs/self-hosted-deployment.md):

| Runtime | Persisted Relay data | Sign-in |
| --- | --- | --- |
| Docker / Node | Named Docker volume | Direct Google, or your own main site |
| Cloudflare Workers | SQLite-backed Durable Object | Direct Google, or your own main site |

Build from a source checkout on the deployment machine:

```sh
git clone https://github.com/xuangong/agent-remote-control.git
cd agent-remote-control
```

### Configure authentication

Choose one canonical HTTPS origin, such as `https://agents.example.com`, reachable by browsers and Controllers (no path, query or
trailing slash; plain HTTP only on loopback). Set these for either runtime:

| Setting | Value |
| --- | --- |
| `AGENT_REMOTE_RELAY_URL` | Your canonical site origin. |
| `AGENT_REMOTE_AUTH_PROVIDER` | `google` for direct Google login, or `mainsite` for login through your own website. |
| `AGENT_REMOTE_SIGNING_SECRET` | The Relay's signing key; generate once with `openssl rand -hex 32` and keep it stable across restarts and upgrades. |

For Docker these go in `deploy/self-hosted/.env`; for Workers, ordinary values go in the `vars` of
[wrangler.jsonc](deploy/self-hosted/wrangler.jsonc) and secrets in `wrangler secret put`. Never commit a secret or put it in client assets.

**Direct Google login** needs no other service. Create a Google OAuth client of type **Web application**, register the exact redirect
URI `https://agents.example.com/auth/callback`, and set:

```dotenv
AGENT_REMOTE_AUTH_PROVIDER=google
AGENT_REMOTE_GOOGLE_CLIENT_ID=your-client-id.apps.googleusercontent.com
AGENT_REMOTE_GOOGLE_CLIENT_SECRET=your-private-client-secret
AGENT_REMOTE_GOOGLE_ALLOWED_EMAILS=you@gmail.com,colleague@example.com
```

The allowlist is required: explicit, comma-separated email addresses, no wildcards. Only verified emails are accepted. Website login
does not configure model keys or sign in to agent CLIs.

**Main-site login** (`AGENT_REMOTE_AUTH_PROVIDER=mainsite`, plus `AGENT_REMOTE_ISSUER=https://main.example.com`) delegates sign-in to your
own website, which must implement the signed login and authority APIs of the [main-site contract](docs/main-site-contract.md); an
arbitrary OAuth server is not enough. The two modes keep separate identity namespaces: the same Gmail address in both does not merge
Host ownership or state, and changing modes needs re-enrollment. See [Main-site setup](docs/self-hosted-deployment.md#main-site-setup)
and the [integration guide](docs/current/agent-remote/gateway-relay.md).

### Deploy with Docker

Install Docker Engine with Compose. Node and pnpm are not needed on the deployment machine; [Dockerfile.self-hosted](Dockerfile.self-hosted)
builds from source (its npm registry defaults to the Tencent mirror).

```sh
cp deploy/self-hosted/.env.example deploy/self-hosted/.env
chmod 600 deploy/self-hosted/.env
# Edit .env: your site origin, the chosen auth settings and real secrets.

docker compose --project-name my-agent-remote \
  --env-file deploy/self-hosted/.env -f deploy/self-hosted/compose.yaml up -d --build
```

The Relay listens on **127.0.0.1:5910** of the Docker host (`AGENT_REMOTE_HTTP_PORT` in `.env` changes it). Put an HTTPS reverse proxy in
front of it; the [Caddy and Let's Encrypt](docs/self-hosted-deployment.md#caddy-and-lets-encrypt) section has a working Caddyfile. The proxy must preserve
the public `Host` and `Origin` and allow WebSocket upgrades. Check `curl -fsS https://agents.example.com/health`, then sign in.

### Deploy with Cloudflare Workers

Use Node.js 22+, pnpm 10.34.5 and your own Cloudflare account. In [deploy/self-hosted/wrangler.jsonc](deploy/self-hosted/wrangler.jsonc) set
`name`, `vars.AGENT_REMOTE_RELAY_URL` and the auth settings, and keep the `RELAY`, `RelayObject`, asset and migration definitions. Do not
use `packages/agent-relay-cloudflare/wrangler.jsonc`: it belongs to this project's own deployment.

```sh
pnpm install --frozen-lockfile
pnpm --filter @orchardworks/agent-relay-cloudflare exec wrangler login
pnpm build:relay
pnpm --filter @orchardworks/agent-relay-cloudflare run build
pnpm --filter @orchardworks/agent-relay-cloudflare exec wrangler secret put \
  AGENT_REMOTE_SIGNING_SECRET --config ../../deploy/self-hosted/wrangler.jsonc
pnpm --filter @orchardworks/agent-relay-cloudflare exec wrangler deploy \
  --config ../../deploy/self-hosted/wrangler.jsonc
```

For Google mode also run `wrangler secret put AGENT_REMOTE_GOOGLE_CLIENT_SECRET` the same way. Add `--dry-run` to the deploy to check first.
For your own domain, configure a Workers Custom Domain in `routes` and update the origin and the Google redirect URI together. Session
journals are off by default; [Enabling journals on Workers](docs/self-hosted-deployment.md#enabling-journals-on-workers) turns them on.

### Keep data across upgrades

Docker: keep the Compose project name, the `relay-state` volume (mounted at `/data`) and the private `.env`; upgrade with `up -d --build` and
never `down -v`. Back up the volume while the Relay is stopped, and run only one Relay on that state. Workers: deploy to the same Worker and
keep its Durable Object namespace, bindings and migrations. There is no automatic migration between runtimes, and changing the auth
provider or identity settings needs a planned re-enrollment. Agent sessions and project files live on the computers and need their own
backups. Details and limits: [Persistence, backups and upgrades](docs/self-hosted-deployment.md#persistence-backups-and-upgrades); before a
release that needs newer Controllers, read the [protocol upgrade runbook](docs/protocol-upgrade-runbook.md).

## Install Controller

[Trusted browsers](docs/account-owner-enrollment.md) can remember program selection and compatible official updates as separate permissions.
For a personal Mac missing its local owner key, [ARC Owner Setup](docs/mac-owner-setup.md) guides registration, a controlled restart,
a signed status check and version verification. Approve the first update on the website. A signed Mac download is pending.
Release operators can [check and package the assistant](docs/mac-owner-setup.md#distribution).

Run this on **each computer that runs agents**, not in the Relay container. Install Node.js 22+ with npm and at least one agent CLI, and
sign in to that CLI locally. The Controller detects Codex, Claude Code, Copilot, OpenCode and pi installations (and DSH through its
separate Host plugin) at startup and every minute.

The installers, [install.sh](install.sh) (macOS, Linux) and [install.ps1](install.ps1) (Windows), are served by your site at `/install.sh` and
`/install.ps1`. The simplest route is **Settings → Computers → Pair a computer** on your site: it shows a pairing key and the command.
The command has this shape; pass your own site with `--server` / `-Server`, or the installer targets its default public service:

```sh
curl -fsSL 'https://agents.example.com/install.sh' | sh -s -- --server 'https://agents.example.com' --providers claude
```

```powershell
$installer = Invoke-RestMethod 'https://agents.example.com/install.ps1'
& ([scriptblock]::Create($installer)) -Server 'https://agents.example.com' -Providers claude
```

`--providers` / `-Providers` takes `codex`, `claude` and `copilot` (default `codex`) and checks those CLIs before the first start; OpenCode and pi
are found by the Controller afterwards. `--install-codex` installs a pinned Codex if none exists, `--no-start` installs without pairing, and
`--key-file` supplies the pairing key from a private file. The installer downloads a published Controller from this project's GitHub
Releases, verifies its SHA-256 and platform, then installs it with npm; it prompts for a Host name and the key (hidden) and waits for
registration. An existing installation offers Update, Clean install or Cancel. Releases target macOS, Linux and Windows and are fully
tested on macOS arm64 ([platform coverage](docs/controller-updates.md#platform-coverage)); a remote update that fails to start rolls back.

Check the result:

```sh
agent-remote-controller --version
agent-remote-controller status      # expect "uplink: registered"
```

More: the [installation guide](docs/controller-install.md) (PATH, startup services, containers, building a package from source), the
[Controller CLI guide](packages/agent-controller/README.md), [Controller updates](docs/controller-updates.md), and the
[shared native runtime](docs/current/agent-remote/codex-shared-runtime.md) for using one Codex session from a desktop terminal and the phone.

### Pair Controller with your site

1. On your site, sign in and open **Settings → Computers → Pair a computer**, then generate a pairing key. Each key enrolls one Host.
   Choose **Host only** to keep the computer's existing agent credentials; **Gateway token + CLI setup** (main-site mode only) is for a
   main site that also issues model keys.
2. Run the displayed command on the computer and paste the key at the hidden prompt. Never put the key in a command argument.
3. `agent-remote-controller status` reports `uplink: registered`; the computer shows in Settings → Computers, and you can create bots there.

The Controller stores the site and device credential in its private state directory (`AGENT_HOST_STATE_DIR`). It connects outbound over
HTTPS/WSS, so no inbound port is needed. Use **Settings → Computers → Agent providers** to disable a provider or **Detect again**.

To move a running Controller to another site, generate a key there and run `agent-remote-controller pair` with `AGENT_HOST_SERVER` and
`AGENT_HOST_REMOTE_KEY` set (read the key privately, for example with `read -rs`); `pair` replaces the uplink and keeps native sessions. One
state directory has one active site. If the Controller is not registered, run `agent-remote-controller diagnostics --source controller --limit 30`.

## Workbenches

A **Window** is a saved arrangement of conversations side by side. A **free workbench** holds any sessions; a **bot workbench** shows one bot,
its work sessions, its ledger and its staff. Reopening restores the Window; layouts sync across pages and sizes. Windows are managed on the
page and from the terminal with `agent-remote-controller window ...` after `agent-remote-controller login`. See
[Bots and workbenches](docs/guides/bot-window-workbench.md) and [Window operations](docs/guides/window-agent-operations.md). Files move
between chat and agents as [resource attachments](docs/resource-attachments.md).

## Run from source

Use Node 22+ and pnpm 10.34.5; run everything from the repository root.

- `pnpm local up` starts the full product (website, Relay, Controller) from this checkout, signed in automatically ([local development](docs/local-development.md)).
- `pnpm dev` starts the account-free diagnostic Workbench at `http://127.0.0.1:6175` and a Relay with the pairing broker at
  `http://127.0.0.1:5910`. Pairing keys are temporary and process-local; restarting clears them. Set `AGENT_REMOTE_PORT` and
  `AGENT_REMOTE_WEB_PORT` to use other ports; `pnpm dev recorded` runs the Recorded fixture, `pnpm dev codex-fixture` a labeled Codex fixture.
- `pnpm start` builds everything, starts native Hosts for Codex, Claude Code and DSH by default (`--providers` adds Copilot), pairs them and prints the URL
  (`--providers codex,claude,copilot,dsh`, `--config`, `--workspace`, ports and homes; `--help` lists all). See the
  [startup guide](docs/runbooks/controller-start.md).

To pair a Controller with `pnpm dev` by hand, generate a key in the Workbench (**Settings → Computers → Pair a computer**) and run:

```bash
export AGENT_HOST_SERVER=http://127.0.0.1:5910
export AGENT_HOST_REMOTE_KEY='paste-the-generated-key'
export AGENT_HOST_WORKSPACE=/absolute/path/to/workspace
pnpm agent-remote-controller start
```

The Controller needs the `AGENT_HOST_*` variables only for first pairing and for overrides; later starts reuse the saved settings. Keys are
never accepted on the command line. `pnpm agent-remote-controller foreground` runs attached for debugging. Pinned compatibility targets are in
[compatibility.json](packages/agent-relay-node/compatibility.json); the [provider baseline](docs/current/agent-remote/provider-support.md) compares providers and
the [onboarding checklist](docs/current/agent-remote/provider-onboarding.md) covers a new one.

### Native providers

The Controller finds each provider's executable on `PATH`; override it, or select a separate native profile, with:

| Provider | Verified with | Executable / profile | Notes |
| --- | --- | --- | --- |
| Codex | CLI 0.162.0 | `AGENT_HOST_CODEX` | [Codex debugging](docs/runbooks/codex-debug.md); shared daemon: `agent-remote-controller codex daemon start` |
| Claude Code | 2.1.247+ (Agent SDK 0.3.247) | `AGENT_HOST_CLAUDE`, `AGENT_HOST_CLAUDE_HOME` | [Claude debugging](docs/runbooks/claude-debug.md) |
| GitHub Copilot | CLI 1.0.83, SDK 1.0.11 (official SDK over stdio, no ACP) | `AGENT_HOST_COPILOT`, `AGENT_HOST_COPILOT_HOME` | [Copilot audit](docs/current/agent-remote/copilot-support-audit.md); `pnpm test:copilot` |
| OpenCode | 2.0.25+ | `AGENT_HOST_OPENCODE`, `AGENT_HOST_OPENCODE_URL` | Managed local server on port 4096; [OpenCode setup](docs/opencode.md) |
| pi | 0.73.1 (RPC mode) | `AGENT_HOST_PI`, `AGENT_HOST_PI_HOME` | [pi audit](docs/current/agent-remote/pi-support-audit.md) |
| DSH | 0.1.2-rc.1 | `node scripts/dsh-debug.mjs` | Host plugin; [DSH runbook](docs/runbooks/dsh-debug.md) |

Native sign-in and settings stay with each CLI; the Controller never reads or stores model credentials. Newer native releases than the
verified ones are not covered automatically. Use a different `AGENT_HOST_STATE_DIR` to run a second Controller next to an existing one.

DSH runs through its own outbound Host plugin: `pnpm --filter @orchardworks/dsh build:bundle` builds
`packages/agent-remote-dsh/dist/host-bundle/orchardworks-dsh-host-0.1.0.tgz`, which is installed with the DSH CLI
(`dsh plugin --profile web add file:...`); the [DSH runbook](docs/runbooks/dsh-debug.md) has the guided setup and the
`AGENT_REMOTE_SERVER_URL` / `AGENT_REMOTE_ACCESS_KEY` / `AGENT_REMOTE_INSTANCE_NAME` settings. A pairing key from the diagnostic
Workbench is valid for new connections for 24 hours and binds to one installation.

## Development and verification

Run `pnpm task:start` when you begin a task so `pnpm verify:changed` compares with that commit, and work in a worktree under `.worktrees/`.

```bash
pnpm verify:changed       # build and type-check changed packages and dependents, then the changed modules' tests and seam suites
pnpm test:unit <package> [file]   # unit tests of one package or file
pnpm verify               # full gate: compatibility check, build, typecheck, unit tests; run at the end of a step and before a merge
pnpm test:components      # Workbench fixture pages in a real browser, no Relay
pnpm test:e2e:flows       # real browser, Relay and Controller with a scripted provider (also with E2E_BROWSER=webkit)
pnpm test:providers       # the provider conformance kit
pnpm test:local           # native suites that need this machine's signed-in agents
pnpm arch:check           # layer rules of architecture/modules.json
pnpm lint:docs
```

There is no hosted check on push; run the commands above yourself. The unit suite excludes `*.local.test.ts` and passes on any machine.
Test scripts enforce per-test and outer process deadlines; browser tests use free ports and refuse to reuse a running server (set
`AGENT_REMOTE_TEST_RELAY_PORT` and `AGENT_REMOTE_TEST_WEB_PORT` for concurrent runs). Native suites probe each executable's version
first and report the path and version; these are test prerequisites, not product guarantees ([test layers](AGENTS.md),
[provider runbooks](docs/runbooks/)).

### Merging into main

The implementation digest of `packages/agent-relay-node/compatibility.json` covers every tracked source file, so task branches never commit
it: `pnpm compatibility:check` reports a stale digest on a task branch and passes, and fails on `main`, on a detached HEAD and in the release
workflows. The same holds for the generated index of [open items](docs/superpowers/open-items/README.md) and the legacy stylesheet token
budgets (`packages/agent-remote-lab/src/ui/legacy-token-budget.json`, a ceiling that only falls). Whoever merges into `main` finishes there:

```bash
git switch main
git merge --no-ff feat/my-task
pnpm postmerge       # regenerates the digest and the index, lowers the budgets, commits them alone and checks them
git push origin main
```

`pnpm postmerge` runs only on `main`, after the merge commit; with nothing to regenerate it commits nothing. A branch that carries a digest
update merges through the file's merge driver (`.gitattributes`; `pnpm install` and `pnpm task:start` register it).

### Releases and deployment

Follow [independent release control](docs/owner-release.md) before live changes and through fleet acceptance.
`pnpm gate:release` selects tiers against the Controller or Relay deployment baseline. `pnpm release:controller <version> --summary "..."`
cuts a Controller release, and `pnpm deploy:relay` deploys the Relay only. See [Controller npm releases](docs/controller-npm-release.md) and the
[protocol upgrade runbook](docs/protocol-upgrade-runbook.md). Do not publish or push without the owner's go-ahead.

## Package boundaries

| Package | Owns |
| --- | --- |
| `agent-provider-sdk` | Native-independent session and observation contract. |
| `agent-provider-codex`, `-claude`, `-copilot`, `-opencode`, `-pi`, `-dsh` | Native interpretation and runtime adapters, one per agent. |
| `codex-daemon-client` | Codex app-server transport, thread routing and daemon recovery. |
| `agent-remote-protocol` | Public schemas, codecs, versioned uplink envelopes, shared model types and contract fixtures. |
| `agent-timeline` | Canonical timeline rows, item identity and projection to timeline entries. |
| `agent-session-runtime` | The Controller's session execution, ordered public state, transport and uplink clients. |
| `agent-remote-journal`, `agent-remote-journal-sqlite` | Relay-side session journals and their SQLite storage. |
| `agent-relay-core` | The Relay: brokering, account state, journal fan-out, authentication and the HTTP and socket edge. |
| `@orchardworks/agent-remote-controller` (`packages/agent-controller`) | The Controller: session core, publisher, native owner, bot tools and the command line. |
| `@orchardworks/agent-relay-node`, `agent-relay-cloudflare` | The Relay's Node host (local authorizer, Devbox, static serving, pairing broker) and its Cloudflare Worker with a SQLite Durable Object. |
| `agent-platform`, `agent-remote-tunnel` | Node filesystem primitives shared by Controller and Relay, and the HTTP tunnel between a Relay and a Controller. |
| `agent-client`, `agent-client-web` | Headless client (connection, replica, device store, send state) and its React views, IndexedDB and styles. |
| `@orchardworks/agent-remote-lab` | The Workbench web app and its tests. It carries no server. |
| `agent-remote-debugger` | Headless Session View debugging through `ardb`. |
| `agent-remote-dsh` | DSH native catalog, shared-session setup and the DSH Host bundle (`@orchardworks/dsh`, `@orchardworks/dsh-host`). |
| `agent-remote-fixtures`, `agent-remote-seams`, `@orchardworks/agent-e2e` | Test support: transcripts and harnesses, seam tests, and the e2e stack with its main-flow tests. |

All workspace packages use the `@orchardworks` scope. Layers and import rules are in the
[target architecture](docs/superpowers/specs/2026-11-18-target-architecture-and-tests.md); `pnpm arch:check` enforces them against
`architecture/modules.json` and `architecture/exceptions.json`. See also the [product design](docs/blueprint/agent-remote-observation.md),
the [architecture map](docs/current/agent-remote/README.md) and the [source and license notices](NOTICE.md).

## Session View debugger

`ardb` (in `packages/agent-remote-debugger`) is a headless Session View over the same public HTTP/WebSocket protocol as the browser, for
protocol and state debugging and scripted regression. `ardb server` starts a local Relay and serves the product Timeline and Chatbox. See
the [command guide](packages/agent-remote-debugger/README.md).

```bash
pnpm ardb server --provider codex --cwd /path/to/workspace --open
pnpm ardb provider list --json
pnpm ardb inspect AGENT_ID --json
pnpm ardb timeline AGENT_ID --tail 20 --json
pnpm ardb send AGENT_ID "Hello" --json
pnpm ardb protocol trace AGENT_ID --jsonl --until idle --timeout 10000
```

Use the public Relay agent ID, not the native CLI session ID. `--relay` and `--origin` override the defaults `http://127.0.0.1:5910` and
`http://127.0.0.1:6175` (also `AGENT_REMOTE_URL` and `AGENT_REMOTE_ORIGIN`); `ardb --help` lists every command.
