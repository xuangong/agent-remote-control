# Controller installation and updates

Run `install.sh` on macOS, Linux (x64/ARM64), or **inside an existing Docker
container**. First installation guides pairing. Existing installations offer
**Update**, **Clean install**, or **Cancel** (the default).

On Windows, use `install.ps1` with the same installation and update choices.

## Windows PowerShell

Windows PowerShell 5.1 and PowerShell 7 are supported. Install Node.js 22 or newer
with npm first; `curl.exe` and `tar.exe` must also be available. No administrator
terminal or execution-policy change is required for the pipeline entry:

```powershell
irm https://raw.githubusercontent.com/xuangong/agent-remote-control/main/install.ps1 | iex
```

For options, invoke the downloaded script as a script block:

```powershell
$installer = irm https://raw.githubusercontent.com/xuangong/agent-remote-control/main/install.ps1
& ([scriptblock]::Create($installer)) -InstallCodex
# Existing installation: approve an upgrade, or explicitly reinstall the runtime.
& ([scriptblock]::Create($installer)) -Yes
& ([scriptblock]::Create($installer)) -Clean -Yes
```

Releases built with this installer also include `install.ps1` as a download asset,
at `https://github.com/xuangong/agent-remote-control/releases/latest/download/install.ps1`.
Earlier releases without this asset require the repository URL above.

First installation asks for the Relay, Host name and a hidden one-time pairing key.
Existing installations show **Update / Clean install / Cancel**, defaulting to
**Cancel**. `-NonInteractive` never prompts; use `-Yes` to approve an update or
`-Clean -Yes` to approve a reinstall. Both delegate to the existing Controller's
update command and preserve its identity, settings and history. A stopped Controller
must be started first. A legacy Controller without the update command requires a
one-time launcher upgrade; the installer will not silently replace it.

Default locations are `%LOCALAPPDATA%\agent-remote-controller` for packages,
its `bin` subdirectory for commands, and `%USERPROFILE%\.agent-remote-control\agent-host`
for state. `-Prefix`, `-BinDir`, and `-StateDir` accept absolute paths. The generated
command respects `AGENT_HOST_STATE_DIR` at runtime. Existing wrappers keep their
state directory unless explicitly overridden. The script prints the directory to
add to your user PATH; it does not edit PATH permanently. Use the generated
`agent-remote-controller.cmd` directly when local PowerShell script execution is disabled.

For automation, use `-KeyFile C:\private\pairing-key` with `-NonInteractive`, or
download the script before using `-KeyStdin`. Never put a pairing key in command
arguments. `-NoStart` installs without a pairing key or service startup. `-Foreground`
keeps the Controller in the current terminal. `-Version X.Y.Z` selects a release.
Selected providers must be installed; `-InstallCodex` optionally installs the same
pinned Codex version as the POSIX installer in a private directory.

The Windows installer verifies the release manifest, platform, Node version,
SHA-256 and package identity before activation. npm lifecycle scripts are disabled.
Temporary directory locks are retried during installation. Pairing credentials are
never written into command wrappers, and the calling shell's Host environment is
restored on exit.

### Finding Codex, Claude Code and the other coding agents on Windows

The Controller looks for each coding agent (`codex`, `claude`, `copilot`, `opencode`, `pi`) on the
PATH. On Windows it reads the PATH again on every scan from the machine and user `Path` in the
registry, so an agent installed after the Controller started is found within a minute, with no
restart and no new terminal. It also looks in the usual install folders: `%USERPROFILE%\.local\bin`,
`%APPDATA%\npm`, `%USERPROFILE%\.opencode\bin` and `%LOCALAPPDATA%\Microsoft\WinGet\Links`.
An npm `.cmd` launcher is run through the JavaScript file it starts, with the Controller's own Node.
Checking an agent's version waits up to 15 seconds on Windows (5 elsewhere).

When an agent is "Not available", Settings, Computers, the computer, Agent providers says why in
words: not found (and how many PATH folders were searched), the npm package behind a launcher is
missing, the version is older than the one needed, or the version check did not finish.

## Choosing a coding agent executable

When the right program is not the one found first (two installs, a custom location, an agent
outside the PATH), the owner can choose it per computer:

- Website: Settings, Computers, open the computer, Agent providers, **Choose program** under the
  agent. The list shows every program the Controller found, with its version and whether it is on
  the PATH or in an install folder; **Automatic** goes back to the default, and a full path can be
  typed. Saving needs a recent sign-in. The Controller checks the file (absolute path, a file, a
  Windows npm launcher that resolves, a new enough version) before saving; a refused path leaves
  the earlier choice unchanged.
- Command line on the computer: `agent-remote-controller host providers path claude C:\Tools\claude.exe`,
  or `... path claude auto` to return to automatic. `agent-remote-controller host providers`
  shows the program in use.

The choice is stored in `provider-settings.json` in the Controller's state directory and applies
on the next scan without a restart, for an agent that is not running yet. An agent that already
runs keeps its program until the Controller restarts, and the page says so. Precedence is: the
choice made here, then the `AGENT_HOST_CODEX`, `AGENT_HOST_CLAUDE`, `AGENT_HOST_COPILOT`, `AGENT_HOST_OPENCODE` or `AGENT_HOST_PI` environment variable, then automatic; the
page says which one is in effect. Only the owner can choose; a shared user cannot, and a bot's
session cannot. The Controller never runs the program through a shell and only sends the Relay
paths and versions.

## Requirements

- A POSIX shell (`sh`), curl, tar, SHA-256 tools, Node.js 22 or newer and npm in the
  environment where the Controller will run. Bash and the Docker CLI are not required.
- The selected native agents must be on PATH. `--install-codex` installs Codex
  0.155.1 privately if missing, without replacing an existing Codex installation.
- HTTPS access to GitHub Releases and access to the configured npm registry.
- A one-time pairing key from the Agents website for a new Host. The key's purpose
  controls whether enrollment also initializes a Gateway token and CLI configuration.

No source checkout, global npm installation or root access is required. The installer
checks release platform, Node requirement, SHA-256, Git revision and clean build
identity. Controller npm lifecycle scripts are disabled.

## Install and pair

Run:

```sh
curl -fsSL --proto '=https' --proto-redir '=https' \
  https://github.com/xuangong/agent-remote-control/releases/latest/download/install.sh \
  | sh -s -- --install-codex
```

The script reads terminal input through `/dev/tty`, so piping the script does not
consume the pairing key. To inspect it before execution, download it with `-o
install.sh`, then run `sh install.sh --install-codex`. The script is also available
from the repository at
`https://raw.githubusercontent.com/xuangong/agent-remote-control/main/install.sh`.

The installer prompts for the Relay (default `https://agents.xianliao.de5.net`) and
recommends a weather-city-random Host name. It then guides you through:

1. Open the selected Agents website and sign in.
2. Open **Settings → Computers → Pair a computer**.
3. Choose **Host only** or **Gateway token + CLI setup**.
4. Click **Generate pairing key**, then copy only the `arc_...` key from the configuration.
5. Paste the key into the terminal's hidden prompt.

Each pairing key enrolls one Host and expires after use. The installer never logs in
for you, grants Gateway permissions, or accepts a key as a command argument.

```sh
sh install.sh --install-codex --name sunny-hangzhou-a1b2c3 \
  --server https://agents.example.com --providers codex
```

The program is installed beneath `~/.local/share/agent-remote-controller`, the command
in `~/.local/bin`, and state in `~/.agent-remote-control/agent-host`. Use `--prefix`,
`--bin-dir` and `--state-dir` for alternate absolute paths. The installer prints the
command directory if it is missing from PATH; it does not edit shell startup files.
The wrapper uses the stable release launcher, `LC_ALL=C`, and a default
`AGENT_HOST_CODEX_NOFILE=8192`. Explicit environment overrides are preserved.

On macOS and Linux hosts, startup uses the existing launchd/systemd support (or a
manual background process when a service manager is unavailable). The installer
reports ready only after registration. It does not restart a shared Codex daemon.
If startup fails, keep the saved state and inspect `agent-remote-controller status`;
resolve the problem and run `start` with the existing identity instead of creating
another pairing key.

## Inside Docker

Enter your container and run the **same** `curl ... | sh` command above. For example,
you can start an interactive Node image with persistent home and workspace volumes:

```sh
docker run --init -it --name my-agent-host \
  -v my-agent-home:/root -v my-agent-workspace:/workspace \
  -w /workspace node:22-bookworm sh
# Inside the container, run the curl ... | sh command above.
```

The image/environment needs the requirements listed above. The installer detects
`/.dockerenv`, `/run/.containerenv`, or the `container` environment variable, and runs
Controller in **foreground** mode. It does not use launchd/systemd or create another
container. `--foreground` explicitly selects this behavior for other containers.

Keep the foreground process alive to keep the Host online. Closing it stops that
Controller; container restart policy and startup command are controlled by your
container configuration. Persist the installation and Host state (the example
persists `/root`) and the workspace. To start the saved Host again, run its installed
command with `foreground`, without creating a new key. Configure your container's
command to do this automatically if needed. For image builds, use `--no-start` and
run `foreground` at runtime; install as the intended runtime user so the private
package and state directories remain readable.

To update a running container Host, use another shell in the **same** container and
rerun the installer. The local management socket talks to its existing foreground
Controller. It never deletes the container, image, volumes, native CLIs or workspace.

## Cached release verification and offline installation (macOS and Linux)

Use an installer whose help lists `--release-dir`. Cache only the official
`controller-release.json` and the named release tarball together in a private
directory outside the runtime and state paths. Obtain the manifest SHA-256
independently over a trusted channel. Computing it from the cache itself would
allow a replaced manifest to authorize a replaced package.

Supply the absolute `--release-dir`, exact `--version` and trusted
`--manifest-sha256` together. Choose one operation:

- `--verify-only` checks the manifest digest, platform, Node version, package
  checksum and build identity. It never runs the Controller or npm. Check before
  downtime. A successful check does not authorize an uninstall or maintenance.
- `--no-start` repeats verification and installs the command using offline npm.
  It requires a fresh destination with no existing command on PATH, no installed
  runtime and no saved state. It cannot update a Host, install providers, create
  a login job or pair. Use a release with bundled dependencies and a command
  directory supporting hard links.

If interrupted, check the command, runtime and state before any retry. Retry only
on a confirmed empty destination. Preserve unexpected files for inspection.
There is no automatic rollback to a previously uninstalled installation. Full
uninstall removes local identity and credentials. Pairing later requires a live
Relay and registers a new Host. See the uninstall section before deciding whether
to give up an existing identity.

## Retire a macOS or Linux Host and register a new one in the same paths

Run `./reinstall-controller.sh` from a trusted checkout or extracted bundle.
Keep `install.sh` beside it and `scripts/controller/{reinstall-mac,reinstall-linux,mac-replacement}.mjs`
in their original locations. No workspace packages are needed. With no arguments
the command checks the existing installation, Relay and release service, or
reports the existing journal. It does not download, uninstall, start or pair.

Use the official 0.3.66 Host-only installation in the default paths and the
pinned 0.3.70 release. Run as the login user outside managed sessions with
Bash, Node 22+, npm, curl, tar, which, sha256sum or shasum, an independent
Codex CLI, an existing owner CLI login and independent recovery access.

- On macOS use Terminal.app at the console with one matching launch agent.
  The original `node scripts/controller/reinstall-mac.mjs` entry still works.
- Linux needs one enabled, active Controller service under
  `~/.config/systemd/user`, a working `systemctl --user` login session and
  `XDG_RUNTIME_DIR`. A headless login with an independent interactive terminal
  works without a desktop. Use another device for the website. Manual daemons
  and containers without the user manager cannot verify login startup.
  This script does not enable lingering or change system services.

**Decide on retirement separately from an upgrade.** Follow
[Team maintenance](team-maintenance.md) and [owner controls](owner-release.md).
Never use retirement to complete a release, recover a pending update, move roles
or resume Team work. No replacement pairing during a maintenance window. An
open phase does not establish that a window has ended. The owner must control
all writers, competing managers, restores, shared native sessions, alternate
installations and unattended work through independent verification after pairing.
The command checks known paths, PATH and standard user login jobs. It cannot
discover arbitrary other installations or establish external exclusion.

Local signing and Host-only pairing are separate. The official uninstaller and
first start do not require an Ed25519 key. When a public key already exists,
the script checks the original trust anchor and running Controller, and requires
the same public key before the new start. Never remove a key to change paths.
If the owner independently confirms this installation **never** had a key, the
script checks for an absent file and the exact no-key response to a noninteractive
local challenge. A different response, including a daemon still requesting a
signature, stops the command. The response cannot prove the history of a
missing file or authorize deletion. Stop on lost, changed or uncertain trust.
The script never creates a signing key.

The command recognizes a fresh generation-zero Host without Team records, or
the exact generation-six open 0.3.66 pin with matching installation, completed
0.3.66 operation, local success receipt and pending 0.3.67 operation. It refuses
holds, unknown bindings, active or unresolved seat work and local updates in
progress. In the second case an independent operator must first close any
window, exclude further dispatch, reconcile all consumers, queues, receipts
and balances against independent local evidence and the Relay, and retain the
original journal, binding, pin and non-secret progress evidence outside the
installation. For a configured signer compare signed local Team status. Without
a key that command stays forbidden. Stop if the decision requires signed Team
review, if any local work cannot be accounted for independently, or if the
old identity must continue. A fresh Host cannot authorize an in-place update
or complete a protected handoff. Keep the old operation unknown and isolated.
Never clear or replay it. If preserving local evidence requires keeping the installation, stop and
use the documented independent recovery review.
Never treat history alone as proof of current activity or of drain.

Read the Team counts as observations. Each row is a membership. Several
memberships can share a key for a Host, provider and native session. A missing
native session can also group several rows. Neither count measures processes.
Reasons may overlap. A null key count means at least one key was unavailable.
Every row is checked even if another row with the same key is idle.

- An idle abandoned seat, a queued message or a settled routine receipt awaiting
  cleanup alone permits continued review. Preserve the original records.
- Busy or unknown presence needs independent review even when it may be old.
  A working task, active goal, background work, pending creation, held seat
  or outstanding routine also stops the script. Check writers and ownership
  outside the affected sessions. Never mark work settled to pass this check.
- The Relay's unresolved list can include dispatch in progress, an unknown
  effect or an acceptance without a start or handling receipt. It cannot prove
  that only a notification is delayed. Isolate these cases, preserve the
  original IDs and reconcile through independent owner review without replay.
  This conservative retirement check does not change the Relay's separate
  update, recovery or fence rules.

Accepting interruption of identified private work cannot attest to Team
settlement, exclusive access or permission to pair during a window.

Only after that decision, `./reinstall-controller.sh --apply` (or `-Apply`)
downloads the official manifest and archive into the private directory
`~/.agent-remote-control/reinstall-mac-0.3.70` or its Linux counterpart
`~/.agent-remote-control/reinstall-linux-0.3.70`. It checks the pinned installer,
manifest, package and build before asking once for `ERASE <old-host-id>`. Recheck the
printed Host, registration, installation digest and key fingerprint independently.
**Full uninstall disconnects the Host and destroys its identity, credentials,
Controller history, settings and managed skills. There is no rollback.** It
does not stop the shared Codex daemon. After a second check the command runs
the official uninstaller once. It requires the Relay acknowledgement, stopped
processes, absent login job and empty destination before installing offline.

Review the old uninstall mark and original records from independent owner
access. The normal run retains only the verified public Ed25519 SPKI in
memory for restoring local signing trust, if configured. It creates no key.
Enter a fresh Host-only invitation per computer from the original Relay at
the hidden prompt. To keep the same Computers entry, verify official replacement
pairing is available **before uninstalling** and use that invitation for the
printed old Host. Ordinary pairing registers a new Host. The script does not
merge by name, delete old records or migrate Bot sessions.
This uses the official interactive installer's first-start interface. Online
pairing requires network access. The command checks the new Host and installation
identities, release, registration, login service, running launcher and job count.
Independently verify both website records and the preserved old maintenance
inventory before releasing external controls. Keep the new Host separate from
previous work. Neither sessions nor owner sign-in transfer.

### Interruption review

Preserve the private directory and `progress.json`. Run `./reinstall-controller.sh`
without arguments to review the journal. A forced exit can leave the `active`
lock directory behind. `"active":true` means the lock exists. It does not tell
you whether the script is still running. Only after independently confirming
that the original script and its installation helpers have exited and no other
writer is changing the installation may the owner move the stale lock aside
for evidence. The registered Controller may still be running. Never remove
or reset the journal.

With an existing journal, do not repeat `--apply`. After review, run
`./reinstall-controller.sh --resume`. It cannot uninstall. If recovery needs the
original public SPKI, supply only the one matching the recorded fingerprint.
Follow the recorded phase.

- Before a journal exists, verify the original installation is intact. No
  uninstall was authorized by the script without a durable journal.
- At `uninstalling`, establish the old Relay mark, unchanged bindings and
  complete local absence independently. Stop on partial removal or uncertainty.
- At `removed` or `installing`, the command verifies the cache, installs only
  into empty paths or checks an already published target. Preserve unexpected
  files or damaged assets for review. Never force a retry.
- At `installed`, check the offline target and repeat the online review.
- At `pairing` or `complete`, only registration checks run. A lost response,
  invalid invitation or interrupted input needs independent review. Never
  retry a possibly consumed invitation.

## Existing installations

The installer finds its command in `--bin-dir`, or PATH when that option is omitted.
The existing wrapper retains its configured state directory unless you explicitly
provide `--state-dir` or `AGENT_HOST_STATE_DIR`. Compatibility is checked against the
running Controller's platform, architecture, Node runtime and protocol.

A compatible newer release displays both versions and offers **Update**. **Clean
install** also allows reinstalling the same version. Without a terminal, the default
is to leave everything unchanged. `--yes` explicitly approves an update;
`--clean --yes` explicitly approves a clean reinstall.

```sh
sh install.sh
sh install.sh --version X.Y.Z --yes
sh install.sh --clean --yes
```

Clean install downloads a fresh runtime and dependencies, performs a bounded shutdown,
uninstalls the old managed runtime and installs the fresh package. The bootstrap
launcher, Host identity, device credential, settings and history are retained.
A temporary runtime backup and journal restore the previous version if startup fails
or replacement is interrupted. Successful activation removes the superseded runtime.
It is not a factory reset and does not reinstall Node or native agent CLIs.

The running Controller must support the local `update` command; older versions need
one website update first. Clean install additionally requires this installer's
bootstrap launcher; older launchers only offer ordinary updates. An orphaned state
directory is protected: locate its existing executable rather than creating a new
identity. A stopped Controller must be started with its saved settings first.

Verified updates restart the Controller immediately without waiting for idle sessions
or approvals. Shared Codex daemon tasks keep running. Private tasks, Controller-hosted
tool calls and in-flight requests may be interrupted. Older Controllers can still
report a queued update; the installer does not mistake this for completed activation.
Failed or uncertain requests are never automatically replayed. The local CLI provides:

```sh
agent-remote-controller update --check
agent-remote-controller update --version X.Y.Z --yes
agent-remote-controller update --version X.Y.Z --yes --clean
```

## Automation

Download the script first, then supply a private key file or key input stream:

```sh
sh install.sh --key-file /private/path/pairing-key --name windy-berlin-a1b2c3
# Or: your-secret-reader | sh install.sh --key-stdin --name windy-berlin-a1b2c3
```

`--key-stdin` uses defaults for omitted options without reading the terminal; do not
combine it with piping the script itself to `sh`. Remove external key files after
successful enrollment. `--no-start` installs the command without requesting a key or
starting services. `--version X.Y.Z` selects a specific published release.

## Uninstall

`agent-remote-controller uninstall` removes this computer's Controller (macOS, Linux, Windows; `--keep-data` keeps the state directory, `--yes`
skips the confirmation and is required without a terminal). It prints what it will do, then:

1. turns off login startup (the launchd plist, the systemd user unit, or the Windows Startup file) and stops the Controller and the
   processes it recorded, such as the OpenCode server it started; it never kills by name, and the shared Codex daemon that native Codex owns
   on macOS and Linux keeps running;
2. tells the Relay, with the saved device credential, that the computer was uninstalled, so **Settings → Computers** shows it as
   **Uninstalled** with the date, and its sessions and bots say so instead of "offline". If the Relay cannot be reached the command warns and
   continues; the website then shows the computer as offline until you remove it there;
3. removes the Codex skills the Controller placed (`agent-remote`, and the `arc-*` folders that carry the library marker), the command
   (`~/.local/bin/agent-remote-controller`, or `agent-remote-controller.cmd`, `.cjs` and `.ps1` in the bin directory on Windows), the
   runtime (`packages` and `native` under `~/.local/share/agent-remote-controller`, or `%LOCALAPPDATA%\agent-remote-controller`) and, unless
   `--keep-data`, the state directory `~/.agent-remote-control/agent-host` (credentials, pairing, history).

Your own Claude and Codex sessions, settings and logins, native CLIs, and Node are never touched. It finds the runtime from the launcher that
runs it or from the command it removes, never from a guess; pass `--prefix` and `--bin-dir` if you installed somewhere else. On Windows the
running launcher's files can be locked: the report names what stayed, to delete once the command has ended.

Pairing again after `--keep-data` registers the same Host and clears the mark; a fresh install without the state directory is a new Host, and
the uninstalled one stays on the website until you remove it. Deleting the files by hand, without the command, cannot tell the Relay, so the
computer keeps showing as offline.

## Validation

`pnpm test:installer:windows` runs the Windows PowerShell installer against real
local npm archives and generated commands, with isolated download and service
fixtures. It covers upgrade/reinstall consent, default cancellation, protected state,
checksum and identity failures, pipe execution, and paths with spaces and Unicode.
It does not pair or restart the user's Host.

`pnpm test:setup` covers fresh installation using real local npm archives, disabled
lifecycle scripts, invalid releases, hidden terminal input, explicit update/clean
consent, protected existing state, piped `sh` execution and container foreground
behavior. Downloads and service startup are isolated fixtures; no real Host is paired.
Controller tests use real management sockets and launcher children for shutdown,
clean replacement, failed activation and interrupted-reinstall recovery.
