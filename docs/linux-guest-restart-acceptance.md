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
3. Choose an isolated test `AGENT_HOST_STATE_DIR` and a unique guest inventory identifier
   (8–128 characters matching `[A-Za-z0-9][A-Za-z0-9._-]{7,127}`), for example
   `disposable-linux-vm-01`.
4. Provision a **disposable test** Ed25519 public key in `$AGENT_HOST_STATE_DIR/owner-public-key.spki`
   as a regular file with mode `0600` (see [docs/owner-key.md](owner-key.md)). Record its lowercase
   DER SHA-256 fingerprint (`EXPECTED_SHA256`).
5. Under the test account inside the disposable guest, manually register and enable the `systemd --user`
   Controller unit for `$AGENT_HOST_STATE_DIR` and enable linger (`loginctl enable-linger <test-user>`)
   using the guest's approved procedure.

## Independent approval and observations

A guest ID labels an inventory record. It never grants permission. Use only
a disposable VM explicitly authorized through an independent owner channel.
Do not collect on an existing Host. Keep the release stopped without the
following external controls. No signing service or trust enrollment is
supplied by this repository.

On a separate trusted verifier the operator preinstalls the current single-run
enrollment as a regular `0600` file `.arc-disposable-guest.json` directly
in the verifier account's OS home. Protect the account and home independently
of the guest. Never import the file from a submitted snapshot or proof.
The file is an ordered JSON object containing the following fields.

- `guestId`, `user`, `stateDir` (absolute), `unitName`, `expectedSha256`
  matching the approved installation and provisioned Controller public key.
- `runId`, a fresh random 64-character lowercase hex value for this VM run,
  supplied to capture as RUN_ID. Never reuse an enrollment. Retire it on
  completion. Rechecking an identical signed report is the same observation.
- `instance`, the lowercase SHA-256 of the independently attested VM identity.
  `issuedAt` and `expiresAt` are epoch milliseconds enclosing all observations
  and verification.
- `owner` and `collector`, separate trusted Ed25519 public keys in base64
  DER SPKI, distinct from the Controller signing key.

An independent owner approves the exact enrollment before any operation.
An independently trusted collector must verify the actual VM identity, user,
build, service and capture source out of band on every stage. Never sign
caller-supplied JSON or evidence from a simulation. The proof file contains
`approval` and a `signatures` object keyed by the three stage names. Sign
UTF-8 JSON.stringify bytes and preserve key order. Let digest(x) be the
lowercase SHA-256 of those bytes for x. Encode signatures as base64.

- Owner signs `["arc-disposable-guest-v1", enrollment]`.
- Collector signs `["arc-guest-observation-v1", digest(enrollment), stage, digest(snapshot)]`
  after that stage's observations.

The verifier checks the active scope and signatures. It cannot establish
whether an external collector was provisioned honestly. An absent trust
file, missing proof, unsigned report or changed registration remains unverified.
The verdict always includes `releaseAuthorized: false`. A guest observation
cannot substitute for a maintenance approval or business gate.

## Staged read-only acceptance procedure

Keep a private output directory inside the guest (for example `mkdir -m 0700 -p ~/arc-guest-evidence`).

### Stage 1: `pre-reboot`

Verify the baseline before rebooting the guest:

```sh
node scripts/linux-guest-restart-acceptance.mjs capture \
  --stage pre-reboot \
  --guest disposable-linux-vm-01 --run "$RUN_ID" \
  --state-dir "$AGENT_HOST_STATE_DIR" \
  --out ~/arc-guest-evidence/pre-reboot.json
```

### Stage 2: `post-login`

Open a fresh real login session for the test account inside the disposable guest (SSH or console
login, not a non-login subshell), then capture the login observation:

```sh
node scripts/linux-guest-restart-acceptance.mjs capture \
  --stage post-login \
  --guest disposable-linux-vm-01 --run "$RUN_ID" \
  --state-dir "$AGENT_HOST_STATE_DIR" \
  --out ~/arc-guest-evidence/post-login.json
```

### Stage 3: `post-reboot`

Manually reboot the **disposable guest VM** (never the host). After the guest comes back up, log in
to the test account and capture the post-reboot observation:

```sh
node scripts/linux-guest-restart-acceptance.mjs capture \
  --stage post-reboot \
  --guest disposable-linux-vm-01 --run "$RUN_ID" \
  --state-dir "$AGENT_HOST_STATE_DIR" \
  --out ~/arc-guest-evidence/post-reboot.json
```

### Final verification

Transfer all three snapshots and the proof through the trusted evidence channel. Evaluate them together on the separate verifier. The command exits `0` only if every criterion passes **and**
all three snapshots were captured in real disposable-guest read-only mode (`realAcceptanceExecuted: true`):

```sh
node scripts/linux-guest-restart-acceptance.mjs verify \
  --pre-reboot ~/arc-guest-evidence/pre-reboot.json \
  --post-login ~/arc-guest-evidence/post-login.json \
  --post-reboot ~/arc-guest-evidence/post-reboot.json \
  --expected-sha256 "$EXPECTED_SHA256" --proof "$PROOF_FILE" \
  --out ~/arc-guest-evidence/verdict.json
```

## Pass and rejection criteria

Missing or inconsistent required evidence fails verification (`passed: false`) with explicit `reasons`:

| Check | Requirement | Failure behavior |
| --- | --- | --- |
| Guest identity | Valid `--guest` / `ARC_DISPOSABLE_LINUX_GUEST_ID` present and identical across all three stages | Refused at capture or failed with `cross-stage-guestId-mismatch` |
| Complete stages | `pre-reboot`, `post-login`, and `post-reboot` snapshots all present with matching `user`, `stateDir`, and `unitName` | Failed with `<stage>:missing-snapshot` or `cross-stage-*-mismatch` |
| Real `systemd --user` | `show-environment` exits `0`, manager is `running`/`degraded`, unit is `loaded`, `enabled`, `active`, `MainPID > 0`, unit contains `AGENT_HOST_SUPERVISOR=systemd`, `AGENT_HOST_STATE_DIR`, and `WantedBy=default.target`, `autostart.json` has `enabled: true` | Failed with `<stage>:systemd-*` / `<stage>:service-*` / `<stage>:unit-*` / `<stage>:autostart-disabled` |
| Real login | `post-login` observes `loginctl` `State=active` and at least one session for the test user | Failed with `post-login:missing-active-login-session` |
| Linger | `loginctl show-user` reports `Linger=yes` in both `pre-reboot` and `post-reboot` | Failed with `pre-reboot:linger-not-enabled` / `post-reboot:linger-not-enabled` |
| Cross-boot persistence | `/proc/sys/kernel/random/boot_id` differs between `pre-reboot` and `post-reboot`, timestamps are monotonic | Failed with `post-reboot:boot-id-unchanged` or `non-monotonic-timestamp` |
| Owner key & runtime files | `owner-public-key.spki` is a regular file, not group/world writable (`(mode & 0o022) === 0`), canonical Ed25519 SPKI with matching SHA-256 across all stages; `daemon.json` is `0600` with `pid === MainPID` | Failed with `<stage>:owner-key-*` / `<stage>:daemon-*` |
| Real execution marker | All three observations in disposable guest mode have independently authenticated provenance and a valid owner-approved scope | Reports `realAcceptanceExecuted: false`, `evidenceStatus: "not-run-real-guest"`, `passed: false` |

## Simulated verification of the acceptance tool

Run the unit suite (uses synthetic ports and mock snapshots; leaves `realAcceptanceExecuted: false`):

```sh
timeout 15 node --test --test-timeout=2000 scripts/lib/linux-guest-acceptance.test.mjs
node scripts/linux-guest-restart-acceptance.mjs status
```
