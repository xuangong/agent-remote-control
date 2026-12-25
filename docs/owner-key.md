# Persistent local owner verification

For compatible official updates on Windows, Linux or macOS, see [one-time browser approval](account-owner-enrollment.md#first-use-on-a-personal-computer). It uses the current login and leaves local signing separate.

See [Mac local owner setup](mac-owner-setup.md) for the personal Mac enrollment and status verification assistant.

New owner? [Create and back up a dedicated signer, then verify the first challenge](owner-first-use.md).

The managed Controller reads `owner-public-key.spki` directly from the installation's existing
`AGENT_HOST_STATE_DIR` at startup. Without an override the directory is
`.agent-remote-control/agent-host` in the login user's home. The launchd job, systemd user unit,
Windows Startup helper and Windows relaunch path already carry this directory. Rewriting those
jobs, updating the package and replacing a Relay pairing do not provision a different owner.
Treat Windows and WSL as distinct installations.

## Provision and rotate

1. Use the independent owner console to verify the installation and its state path. Protect the
   directory, parent paths and executable from sessions and other accounts. Use an existing isolated
   signing environment. No extra physical device is required. Never put a private key on the Controller.
2. Provision **only** the canonical base64 Ed25519 DER SubjectPublicKeyInfo as a single ASCII line
   in the file above. LF and CRLF are supported. Use an atomic replacement with a regular file.
   Use mode 0600 on Unix and restrict Windows NTFS ACLs so the file owner is the service account
   (or `SYSTEM` / `Administrators`) and no other account has effective write, modify, delete,
   change-permissions or take-ownership rights. Unix group or world writable files, Windows files
   owned by untrusted principals or writable by untrusted SIDs (or whose NTFS ACL cannot be
   determined), links, malformed values and other key types are refused across startup,
   `owner-key-check` and update admission. Ordinary read commands and offline recovery remain
   available when the key file is rejected.
   Setup deliberately never imports authority from a session or writes a key through the management API.
3. Verify the lowercase SHA-256 of the DER bytes from the approved owner inventory using the matching
   candidate CLI in the service's state directory environment. For an older installation use the
   independently staged candidate CLI with the correct state directory before the first update.
   `node packages/agent-controller/dist/cli.js owner-key-check EXPECTED_SHA256` runs offline and prints
   a fingerprint only. This compares the file to the expected value and validates the same file
   permissions and Windows NTFS ACL checks as startup. It cannot verify a running daemon.
4. Prove restart and [independent recovery](owner-restart-evidence.md) in isolation first. For rotation,
   keep external control, replace the public file and restart the service under the approved maintenance
   procedure. The previous signer remains active in the existing process until restart. A new challenge
   after restart must succeed for the intended signer. If it fails, recover the approved file independently
   and restart. Never relax the checks or reissue an uncertain update.

The previous foreground environment setting `AGENT_REMOTE_OWNER_PUBLIC_KEY` still supports transient
foreground signing when the file is absent. It cannot enable managed signing or replace a conflicting
file. Managed launches ignore the variable, including after Windows relaunch. No private key or signature
is persisted. The daemon checks its pinned public key and file permissions against disk on update checks,
before accepting a new install and again before activation. A changed, missing or permission-violating
file blocks activation. Inspect the original operation after any interrupted install. Existing operation
receipts remain readable.

Older Controllers lack this guard. Require independent owner admission before dispatching a first
upgrade. A key file alone cannot authorize recovery, demonstrate a working service manager or close
a business gate. Missing notifications and undelivered work remain in the original stores.

## Native rehearsal

On an isolated macOS, Linux or Windows checkout with the repository dependencies installed, run
the following from the repository root using Node 24. The entry point enforces the outer deadline.

```sh
pnpm --filter "@orchardworks/agent-remote-controller..." run build
node scripts/check-owner-restart.mjs
```

The rehearsal runs the service configuration fixtures with temporary homes and stubbed OS commands,
then four successive real Controller processes using the local platform's managed startup mode, an
ephemeral loopback port, temporary public files and transient signing identities. It checks rotation,
loss of configuration, ordinary reads, offline repair and restored signed management. No startup job
is installed in the user's actual profile. This does not test a real login, reboot or real OS account
separation. Keep native job registration and login checks in a disposable OS environment before
production use.
For Linux `systemd --user`, login, linger, and cross-reboot read-only verification in an authorized disposable Linux guest, see [docs/linux-guest-restart-acceptance.md](linux-guest-restart-acceptance.md).
