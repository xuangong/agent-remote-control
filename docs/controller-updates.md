# Controller releases and remote updates

GitHub Releases under `xuangong/agent-remote-control` are the release authority. A stable `controller-vX.Y.Z` release supplies `controller-release.json` and a standalone npm tarball. The manifest binds the version, Git revision, SHA-256, Node minimum and supported OS/architecture pairs. Every release lists `darwin-arm64`, `darwin-x64`, `linux-arm64`, `linux-x64` and `win32-x64`, so each supported platform can install and update; see [Platform coverage](#platform-coverage) for how the platforms are checked. The Relay caches discovery; Hosts independently resolve the requested published version and verify the downloaded bytes. Browser input cannot select an arbitrary executable, URL, package or command.

If the GitHub REST release catalog returns 403 or 429, discovery falls back to GitHub's public latest stable release redirect. The redirect must identify a stable Controller tag in the same repository, and its manifest and package must be available. This fallback only verifies the current latest release; it never substitutes another version for a requested update. Other upstream errors and invalid release metadata remain failures. No GitHub credentials are required.

The **Refresh** button beside **Latest version** checks immediately through
`GET /v1/remote/controller-release?refresh=1`, bypassing the Relay's five-minute
release cache and one-minute error cache. Concurrent checks share one discovery
request. Automatic checks retain caching. While checking, the button is disabled;
a failed check keeps the previous version visible and allows a manual retry.

Hosts register their running Controller identity and update capability. Owners can confirm updates for their own Hosts; shared access never grants upgrade rights. Each Host updates independently when its platform, Node version and Relay protocol are compatible. Website batch updates target eligible online Hosts; unsupported or offline Hosts never block the others. Frontend, Relay, Controller and native runtime do not need matching product versions. Legacy installations display a bootstrap instruction. The website reports offline Hosts as unavailable. The [independent owner executor](owner-release.md#ordinary-controller-updates) starts ordinary updates in parallel and catches up approved offline installations when they reconnect.

A packaged stable launcher supervises the Controller process. Updates install into a new private directory, preserving the previous package, credentials, native configuration and installation ID. The launcher switches its child and commits the active package only after the new Controller registers. Failed startup rolls back; connection loss during upgrade is not itself proof of success. Docker requires the state directory to remain writable and persistent.

Once an owner confirms an update, a verified installation activates immediately. The Controller closes mutation admission before requesting replacement; running tasks, pending approvals, reconnecting sessions and old unknown outcomes do not defer it. Shutdown is bounded and startup failure still restores the previous Controller. The independent shared Codex daemon is not restarted, so its tasks continue. Private agent tasks, Controller-hosted source tools and in-flight requests may be interrupted; clients must inspect uncertain outcomes before retrying. Upgrade status persists locally and remains queryable after reconnect. Download/install failures leave the current process running. No automatic replay of a failed upgrade is performed. A failed update names its step (`download`, `checksum`, `install`, `identity check`, `start check`, `publish`) and the last lines the tool printed, such as npm's own error or the new Controller's startup error, with stack frames left out. Repeated failures of one version back off on the Host: after the first failure a retry of that version waits one minute, and each further failure doubles the wait, up to an hour. Until the wait ends, any request for that version (the page, **Update all**, the command line, a bot) answers with the saved failure and installs nothing; the status carries `failures` and `retryAfter`, survives a Controller restart, and the page keeps showing **Update failed** with the reason and turns **Retry update** on when the wait ends. A newer version can be installed at once.

The first installation of this launcher is manual for legacy Controllers. Updating the package manager installation later should continue to use the same state directory. Releases do not automatically publish to npm; npm publication remains a separate explicit workflow.

## Checking an existing installation

The Unix and Windows installers treat an owner key mismatch, an absent or invalid
key, or an unmanaged launcher as a blocked update. They recognize the messages
from 0.3.66 and 0.3.67 and the newer `update --check` response field `blocked`
(`owner-key` or `launcher`). A normal check with no newer compatible release
still succeeds. After requesting an update, each installer checks the running version against the selected target. If the read fails or the
old version is still running, inspect the current operation before retrying.
A successful version check alone cannot prove a same-version reinstall.

## Automatic startup recovery

The service manager starts the launcher, which runs the Controller as its child.
A candidate has 60 seconds to report durable registration. An exit before readiness,
a missed deadline or an exit during the next three seconds causes one return to
the previous package. While the switch is pending the status stays `restarting`.
A journal retains the previous pointer until the success receipt is written.
If the launcher dies during that switch, its next service start restores the last
confirmed pointer. Clean reinstalls use their separate backup journal. The launcher
does not retry the update or repeatedly restart a failed fallback.

Verify the running version, revision, installation ID, management registration and
update status after recovery. A failed activation can still have run candidate code.
Reconcile pending work, confirm the old runtime is compatible with persisted state,
and use a fresh operation ID for a separately approved update. Registration and a
short survival check do not verify session or business health. Later failures,
incompatible migrations, missing fallback files or an unavailable service manager
require independent recovery. Network loss can prevent either version from
registering. A disconnected machine cannot receive an online recovery request.

The first upgrade still runs under the installed launcher. The 0.3.65 launcher
commits immediately on readiness and lacks the ordinary activation journal. A new
Controller running under such a launcher delays its candidate readiness by three
seconds within the old deadline. It cannot repair an interruption between the old
launcher's pointer and status writes. After a successful managed upgrade the
Controller checks the packaged launcher about a minute after registration and can
replace the bootstrap launcher file. The running supervisor adopts it only on the
next service restart. Verify the actual installed and running launcher separately.

Until the running launcher can correlate an activation with its operation ID,
a subsequent update can stage its package but will refuse activation. Confirm
the replacement file and arrange a supervised restart through independent
management before retrying. An old launcher's completion can appear in live
status when the candidate witnessed that transition. It does not establish
ownership of that operation after a restart or authorize a clean reinstall.

The local updater records the installation, operation ID, target version and
clean flag before dispatch. Its read-only operation lookup reports `applied`
for confirmed local activation, `absent` for known pre-activation failure and
`unknown` for uncertain execution or missing evidence. It cannot certify an
external effect or business health. Never replay an unknown operation.
The files under `controller-updates/operations/` grow with distinct operations.
Monitor free space. Automatic eviction would lose duplicate protection.

## Package contents

The release package carries its dependencies (`bundleDependencies`). After the SHA-256 check, Windows validates the plain npm tar archive and its bundled dependency tree before writing files. It accepts regular files and directories under `package/` and rejects links, conflicting Windows names, extended headers, more than 20,000 entries, files above 64 MiB and expanded archives above 256 MiB. It writes the package into a fresh staging directory and uses npm's `cmd-shim` library for the shell, cmd and PowerShell entry points. A malformed or incomplete bundle fails installation. Only a validated older package without a bundle declaration or installed dependencies goes through `npm install --offline` on Windows. Other platforms retain the offline npm installer. Both paths check the build identity and run the CLI before publishing the directory.

The running updater chooses the installer, so the first upgrade from a version with the npm-only updater still uses npm. Even the online updater in Controllers before 0.3.61 can install a bundled release without fetching dependencies from a registry.

The Copilot CLI's native runtime, a platform package of about 300 MB, is not in the package and no npm install of it fetches the runtime. The Controller prepares it in `<state>/copilot-runtime/<version>` the first time Copilot is needed: it copies a runtime of the pinned version from an earlier installation (the installed launcher's package or a release in `controller-updates/packages`), or fetches that one package with npm, using the Host's own npm configuration, in the background. Until it is ready, Copilot is unavailable with the reason **Preparing** (`runtime_preparing`); provider discovery looks again as soon as it is ready. A failed fetch shows npm's error (`runtime_failed`) and is retried after one minute, doubling up to an hour. A release that pins another Copilot version prepares that runtime the same way and removes the old one; no reinstall is needed. `agent-remote-controller copilot` waits for the runtime instead of failing.

## Platform coverage

Releases are built on one macOS arm64 machine, so only macOS arm64 runs every check natively. The other platforms must stay installable: they can only be tested by using them. Each release therefore lists every supported platform and reduces, rather than removes, the risk for the platforms it cannot run natively:

- `pnpm verify` runs the platform-neutral update, launcher and rollback tests, and the Linux CLI and systemd service tests with simulated systemd. Tests that need Windows itself (process trees, npm shims, login entries, the PowerShell installer) run only on Windows.
- `pnpm test:setup` validates the shell installer, including fresh Linux installations with a simulated `uname`.
- The package contains no native binaries and no package with an install script (`pnpm test:agent-remote-controller-package` checks both). Its JavaScript dependencies are bundled at build time, so every platform installs the same files. Koffi, the Copilot SDK's binding for running the CLI inside the process, is left out: the provider runs the CLI over stdio and never loads it.
- On a Windows or Linux machine with a checkout, `pnpm test:platform:windows` or `pnpm test:platform:linux` runs the native profile from [native platform testing](platform-testing.md). Release notes state which platforms ran native tests for that release.
- Updates stay owner-confirmed per Host and verify the package checksum. A Controller that fails to start rolls back to the previous package, which is kept. Verify session behavior on each platform independently.

## Session protocol transitions

Follow the [protocol upgrade runbook](protocol-upgrade-runbook.md) for the staged
release order, owner confirmation checkpoints, validation matrix and later cleanup.
It includes the verified 1.7.0 / Controller 0.2.40 rollout as a worked example.

Installation compatibility checks the target's Node minimum and OS/architecture, not
whether the old Controller speaks the target session protocol. The website and Relay
separately require the final release to match the Relay's session protocol. The stable
Host management uplink and launcher activation remain independent of session messages.
A successful registration proves activation, not that historical sessions were restored.

Controllers 0.2.0 through 0.2.30 contain a protocol-equality check in their updater.
They cannot download protocol 1.6 releases directly. Website discovery supplies a
verified **0.2.32 upgrade component**, built from `controller-v0.2.30` with only the
updater fix, regression tests, version and generated compatibility metadata changed.
It truthfully retains session protocol 1.5. After it registers, the owner confirms a
second update to the final release. Controller **0.2.31** requires protocol 1.6
in its updater, so it first installs the verified **0.2.33** release before
continuing to protocol 1.7 or newer. Controllers **0.2.32 and 0.2.33 or newer**
can install across a session protocol change. Each step has its own operation ID, checksum verification, activation and
rollback. A missing or incompatible bridge blocks only legacy Hosts. No browser can
skip the bridge by claiming a different installed version.

Release both artifacts before deploying the website path. Reserve `controller-v0.2.32`
for the protocol 1.5 bridge; do not build that tag from main or merge its older runtime
into main. Publish the bridge as a stable, non-latest release, then publish the protocol
final release as latest. Keep the existing 0.2.33 protocol 1.6 release available
for 0.2.31 Hosts, including offline machines that reconnect after deployment. Do not rewrite old release manifests or relabel the new
runtime as protocol 1.5. The normal release manifest format stays unchanged so strict
old decoders can read it. If GitHub rate limits an old Controller, its existing
latest-only fallback cannot verify the non-latest bridge; retry after that limit clears.
This limitation cannot be repaired in the old running updater from the website.

The website does not silently start the second update or update offline Hosts. Reopen
Controller updates after reconnecting and choose **Update Host** to continue. Reloading
the page does not lose the upgrade path: the running Host identity determines its step.
Native Codex and other agent executables are not upgraded by this process.

Upgrade management uses Host uplink version 2 independently of session protocol
negotiation. A session protocol mismatch must not prevent listing the Host,
reading update status, or confirming its next compatible package. Mixed fleets
receive each required intermediate release independently; one unavailable package
does not hide another valid upgrade path. Keep these paths until old installations
have been retired or upgraded; removing them is a separate rollout. Candidate
startup rollback verifies registration, not every session feature, so validate both
management reconnection and session behavior before releasing a new runtime.

## Controller health

Each Controller keeps one hour of failure signals and reports them with its update status, so **Controller updates** shows them without a separate Relay route. The heading counts problems even while collapsed; it checks every five minutes, and every 15 seconds while open. Problems are repeated session attach failures from the same cause (for example a session owned by a native CLI that browsers keep reopening), a native agent exiting unexpectedly five times within ten minutes, and six or more Relay connection drops within an hour. Notices list native agents newer than the versions verified with this Controller and a service launcher that predates launcher updates. Only counts and error codes are kept; request content is not.

After an update commits, the Controller replaces the service launcher installed with the first package with the release launcher. It does so only after the release launcher reads this installation in its `_launcher-check` mode. The previous file remains as `launcher.js.previous`. The running launcher keeps its code until the service next restarts.

## Windows

Windows x64 uses the same release discovery, owner confirmation, checksum verification,
immediate restart admission and registration-based rollback as macOS. A release must list
`win32-x64`; an installed VS Code or native agent does not establish Controller update
support. The Host must report a clean release identity and run through the packaged
`dist/launcher.js` entry point. Development builds and older installations that invoke
`dist/cli.js` directly require a one-time local bootstrap.

Publishing a verified package retries temporary `EPERM`, `EACCES`, and `EBUSY`
directory locks for up to 8.5 seconds. A persistent lock fails the update while
leaving the running version unchanged. Each installation attempt uses a fresh
staging directory, so a directory left behind by failed cleanup is not reused.

On Windows the launcher requests graceful shutdown over its private Node IPC channel.
The Controller closes its Relay connection, releases its owned resources and removes
its daemon state before the replacement starts. An unresponsive child is forcibly
terminated after the shutdown deadline. An independent shared Codex daemon is not
part of this replacement. Both foreground and login-started Controllers support the
shutdown request; loss of the launcher IPC channel also requests cleanup.

For a legacy Windows installation, first finish private native tasks and pending
approvals. Use the same Windows account and `AGENT_HOST_STATE_DIR` as the existing
Controller. Stop the Controller, install the standalone tarball from the selected
`controller-vX.Y.Z` GitHub Release, then start it again:

```powershell
agent-remote-controller stop
# Replace X.Y.Z with the selected published version, including Windows x64 support.
$controllerVersion = 'X.Y.Z'
npm install --global --ignore-scripts "https://github.com/xuangong/agent-remote-control/releases/download/controller-v$controllerVersion/orchardworks-agent-remote-controller-$controllerVersion.tgz"
agent-remote-controller start
agent-remote-controller status
```

Retain the state directory; do not re-pair or delete credentials. Starting the packaged
command rewrites the enabled Windows login entry to use the stable launcher. An
explicitly disabled login preference stays disabled. The website should then report
the running version. Later compatible releases become available under **Controller
updates → Update Host → Confirm update**. This does not publish a release from the
browser or update the native Codex/VS Code installation.

Run `pnpm test:controller-updates` after building workspace dependencies. It covers
real child replacement and rollback, graceful Controller shutdown over IPC with a
real local WebSocket Relay, restart admission, Windows website discovery and owner-only
update requests through the Worker HTTP/WebSocket boundary.

## Linux and containers

Linux x64 and ARM64 use the same release discovery, owner confirmation, verified
installation, immediate restart admission and registration-based rollback. Releases must
list `linux-x64` or `linux-arm64` for the Host. Node 22 or newer and npm are required;
the updater supports official Node installations and distribution npm layouts such as
Debian/Ubuntu's `/usr/share/nodejs/npm`. It runs npm with the current Node executable
and disables lifecycle scripts. No root privileges are required for remote updates:
packages are staged inside the Host's writable state directory.

For a legacy Linux installation, finish private tasks and pending approvals, then
use the same user and `AGENT_HOST_STATE_DIR` to bootstrap the published launcher:

```sh
agent-remote-controller stop
# Replace X.Y.Z with the selected published release version.
controller_version=X.Y.Z
npm install --global --ignore-scripts "https://github.com/xuangong/agent-remote-control/releases/download/controller-v${controller_version}/orchardworks-agent-remote-controller-${controller_version}.tgz"
agent-remote-controller start
agent-remote-controller status
```

Use a Node installation whose global prefix is writable by this user. Retain the
state directory and pairing credentials. Starting the packaged command rewrites an
enabled systemd user service to use the stable launcher. A disabled autostart
preference remains disabled. Without a systemd user manager, `start` can run the
launcher as a manual background process; it still supports remote updates, but has
no service-manager crash recovery. Development builds require a clean published
release before the website can offer remote updates.

In Docker, keep `foreground` as the command. The container entrypoint rejects
`start`, `_serve` and `autostart`, which would introduce a competing daemon or service
manager. The process chain is container init → entrypoint → stable launcher →
Controller. An update replaces only the Controller child; the container restart
policy handles exit of the outer process. SIGTERM is forwarded through the chain for
graceful shutdown. Keep a stop grace period of at least 30 seconds, as in the supplied
Compose file.

Persist `/data` (including `/data/host/controller-updates`) as a writable volume owned
by the container user. The launcher restores the selected version after container
restart or recreation with that volume. Do not remove the volume, run npm globally
inside a running container, or restart the container merely to apply a website update.
A read-only image filesystem is compatible if the state volume, npm cache and temporary
directory remain writable. GitHub and npm registry access are required. To bootstrap
a legacy image, rebuild it with a published launcher package and recreate the container
with the existing volumes. Website updates change the Controller package; Node,
native agents and the base image remain managed through image deployment.

Once bootstrapped, Linux Hosts appear under **Controller updates → Update Host →
Confirm update**, including eligible Hosts in batch updates. Publishing a new GitHub
release remains separate from requesting installation on a Host.

`pnpm test:controller-updates` covers Linux website eligibility, real npm installation
without lifecycle scripts, manual launcher startup, container-entrypoint child
replacement and rollback, and persisted selection after restarting the entrypoint.
`pnpm test:setup` covers rejection of container background commands. The container
process tests run on Linux without requiring a Docker daemon; they do not validate
Docker volume mounts or an actual systemd user manager.
