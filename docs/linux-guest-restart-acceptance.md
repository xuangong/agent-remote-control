# Disposable Linux Guest Restart Acceptance

This runbook defines the formal, repeatable, staged **read-only** acceptance check for verifying
real `systemd --user` registration, login activation, `loginctl` linger, and cross-boot persistence
of the Agent Remote Controller owner key inside an **explicitly authorized disposable Linux guest VM**.

> **Current acceptance status:** `realAcceptanceExecuted: false` (`evidenceStatus: "not-run-real-guest"`).
> Real guest acceptance has **not** been executed in this repository. Simulated tests only validate the
> collector and rejection/pass criteria.

## Scope and safety boundaries

- Run **only** inside a dedicated, disposable Linux guest VM provisioned and authorized for testing.
- **Never** run against a host machine, a real user profile, a production Controller, or real owner
  keys/APIs.
- The acceptance CLI (`scripts/linux-guest-restart-acceptance.mjs`) is **strictly read-only**. It
  only invokes read-only `systemctl --user`, `loginctl`, and `systemd-detect-virt` queries and reads
  local state files. It **never** registers units, enables linger, elevates privileges (`sudo`/`su`),
  modifies host state, or triggers a reboot.
- All setup, login, linger configuration, and guest reboot steps are performed manually by the
  operator inside the disposable guest.
- Missing evidence always fails verification. Simulated snapshots always report
  `realAcceptanceExecuted: false` and `passed: false`.

## Prerequisites (inside the disposable Linux guest)

1. Use a dedicated non-privileged test account on a disposable Linux VM with real `systemd` PID 1
   and `systemd-logind`.
2. Check out the target commit in an isolated directory inside the guest, install dependencies, and
   build `@orchardworks/agent-remote-controller` using Node 24.
3. Choose an isolated test `AGENT_HOST_STATE_DIR` and a unique guest authorization identifier
   (8–128 characters matching `[A-Za-z0-9][A-Za-z0-9._-]{7,127}`), for example
   `disposable-linux-vm-01`.
4. Provision a **disposable test** Ed25519 public key in `$AGENT_HOST_STATE_DIR/owner-public-key.spki`
   as a regular file with mode `0600` (see [docs/owner-key.md](owner-key.md)). Record its lowercase
   DER SHA-256 fingerprint (`EXPECTED_SHA256`).
5. Under the test account inside the disposable guest, manually register and enable the `systemd --user`
   Controller unit for `$AGENT_HOST_STATE_DIR` and enable linger (`loginctl enable-linger <test-user>`)
   using the guest's approved procedure.

## Staged read-only acceptance procedure

Keep a private output directory inside the guest (for example `mkdir -m 0700 -p ~/arc-guest-evidence`).

### Stage 1: `pre-reboot`

Verify the baseline before rebooting the guest:

```sh
node scripts/linux-guest-restart-acceptance.mjs capture \
  --stage pre-reboot \
  --guest disposable-linux-vm-01 \
  --state-dir "$AGENT_HOST_STATE_DIR" \
  --out ~/arc-guest-evidence/pre-reboot.json
```

### Stage 2: `post-login`

Open a fresh real login session for the test account inside the disposable guest (SSH or console
login, not a non-login subshell), then capture the login observation:

```sh
node scripts/linux-guest-restart-acceptance.mjs capture \
  --stage post-login \
  --guest disposable-linux-vm-01 \
  --state-dir "$AGENT_HOST_STATE_DIR" \
  --out ~/arc-guest-evidence/post-login.json
```

### Stage 3: `post-reboot`

Manually reboot the **disposable guest VM** (never the host). After the guest comes back up, log in
to the test account and capture the post-reboot observation:

```sh
node scripts/linux-guest-restart-acceptance.mjs capture \
  --stage post-reboot \
  --guest disposable-linux-vm-01 \
  --state-dir "$AGENT_HOST_STATE_DIR" \
  --out ~/arc-guest-evidence/post-reboot.json
```

### Final verification

Evaluate all three snapshots together. The command exits `0` only if every criterion passes **and**
all three snapshots were captured in real disposable-guest read-only mode (`realAcceptanceExecuted: true`):

```sh
node scripts/linux-guest-restart-acceptance.mjs verify \
  --pre-reboot ~/arc-guest-evidence/pre-reboot.json \
  --post-login ~/arc-guest-evidence/post-login.json \
  --post-reboot ~/arc-guest-evidence/post-reboot.json \
  --expected-sha256 "$EXPECTED_SHA256" \
  --out ~/arc-guest-evidence/verdict.json
```

## Pass and rejection criteria

Every missing or inconsistent field fails verification (`passed: false`) with explicit `reasons`:

| Check | Requirement | Failure behavior |
| --- | --- | --- |
| Guest authorization | Valid `--guest` / `ARC_DISPOSABLE_LINUX_GUEST_ID` present and identical across all three stages | Refused at capture or failed with `cross-stage-guestId-mismatch` |
| Complete stages | `pre-reboot`, `post-login`, and `post-reboot` snapshots all present with matching `user`, `stateDir`, and `unitName` | Failed with `<stage>:missing-snapshot` or `cross-stage-*-mismatch` |
| Real `systemd --user` | `show-environment` exits `0`, manager is `running`/`degraded`, unit is `loaded`, `enabled`, `active`, `MainPID > 0`, unit contains `AGENT_HOST_SUPERVISOR=systemd`, `AGENT_HOST_STATE_DIR`, and `WantedBy=default.target`, `autostart.json` has `enabled: true` | Failed with `<stage>:systemd-*` / `<stage>:service-*` / `<stage>:unit-*` / `<stage>:autostart-disabled` |
| Real login | `post-login` observes `loginctl` `State=active` and at least one session for the test user | Failed with `post-login:missing-active-login-session` |
| Linger | `loginctl show-user` reports `Linger=yes` in both `pre-reboot` and `post-reboot` | Failed with `pre-reboot:linger-not-enabled` / `post-reboot:linger-not-enabled` |
| Cross-boot persistence | `/proc/sys/kernel/random/boot_id` differs between `pre-reboot` and `post-reboot`, timestamps are monotonic | Failed with `post-reboot:boot-id-unchanged` or `non-monotonic-timestamp` |
| Owner key & runtime files | `owner-public-key.spki` is a regular file, not group/world writable (`(mode & 0o022) === 0`), canonical Ed25519 SPKI with matching SHA-256 across all stages; `daemon.json` is `0600` with `pid === MainPID` | Failed with `<stage>:owner-key-*` / `<stage>:daemon-*` |
| Real execution marker | All three snapshots have `realAcceptanceRun: true` and `executionMode: "disposable-guest-readonly"` | Reports `realAcceptanceExecuted: false`, `evidenceStatus: "not-run-real-guest"`, `passed: false` |

## Simulated verification of the acceptance tool

Run the unit suite (uses synthetic ports and mock snapshots; leaves `realAcceptanceExecuted: false`):

```sh
timeout 15 node --test --test-timeout=2000 scripts/lib/linux-guest-acceptance.test.mjs
node scripts/linux-guest-restart-acceptance.mjs status
```
