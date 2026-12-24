# First owner identity for Controller 0.3.66 and 0.3.67

See [Mac local owner setup](mac-owner-setup.md) for the personal Mac enrollment and status verification assistant.

Only the owner performs these steps. Use an independent, offline Bash terminal with trusted
input and display, an encrypted private volume and OpenSSL 3 (`openssl version` must report
OpenSSL 3, including on macOS). Keep the signing environment and recovery access outside the
Controller account and ARC sessions. Never use a shared home, synced clipboard, recorded shell,
chat or remote management session for secrets or signatures. Disable shell tracing.

## Create once

Check your approved inventory and backups first. If a signer or device trust file already
exists, stop and reconcile it using [provision and rotate](owner-key.md#provision-and-rotate).
Pairing and upgrading from 0.3.65 do not create a signer.

Start in a protected directory on the private volume. Choose a strong unique passphrase at
the interactive prompts. The second command asks for it again to derive the public key.
The exclusive directory creation prevents a rerun from overwriting an identity. On any
failure, stop and inspect the partial directory privately.

```bash
(
  set -eu
  umask 077
  mkdir arc-owner
  cd arc-owner
  openssl genpkey -algorithm ED25519 -aes-256-cbc -out owner.pem
  openssl pkey -in owner.pem -pubout -outform DER -out public.der
  openssl base64 -A -in public.der -out owner-public-key.spki
  printf '\n' >> owner-public-key.spki
  openssl dgst -sha256 public.der
)
```

Record all 64 lowercase hex digits independently in the approved inventory. This hashes the
DER bytes, excluding base64 encoding and line endings. Keep `owner.pem` only on the signer and
in a separate encrypted offline backup under your control. Store the passphrase separately
from both. Before enrollment, restore the backup to an isolated empty directory and run this
there. Compare every digit to the inventory and remove the test copy from the protected
volume after verification.

```bash
(
  set -eo pipefail
  openssl pkey -in owner.pem -pubout -outform DER | openssl dgst -sha256
)
```

## Enroll each approved installation separately

Transfer **only** `arc-owner/owner-public-key.spki` to the independent installation operator.
Confirm the full Host ID, installation ID, service state path and fingerprint through a trusted
independent channel. Follow [file permissions and offline verification](owner-key.md#provision-and-rotate).
For first enrollment, publish the complete protected file atomically with a no-replace operation
that fails if the name exists, including a symbolic link. Never overwrite a prior anchor.
Run the matching CLI's `owner-key-check EXPECTED_SHA256` against that state directory. Require
`configured: true` and the exact recorded fingerprint. Stop on mismatch. This checks disk only.

## Confirm after an independently approved restart

At a trusted local management terminal on that installation, run the matching Controller CLI
with `host team-status`. Keep its output private. On the signer, enter the original `arc-owner`
directory and define this function in Bash. It signs only the single local status request
for the installation you enter. It uses a regular temporary file because Ed25519 signing
with OpenSSL needs a known input length.

```bash
sign_arc_team_status() (
  set -eo pipefail
  umask 077
  IFS= read -r -p 'Installation ID from independent inventory: ' id
  IFS= read -r -p 'Exact challenge line from your local CLI: ' line
  [[ $id =~ ^[a-zA-Z0-9._-]+$ ]] || exit 1
  prefix='["arc-local-host-v1","'"$id"'","'
  nonce=${line#"$prefix"}
  nonce=${nonce%%\"*}
  [[ $nonce =~ ^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$ ]] || exit 1
  [[ $line == "$prefix$nonce"'",{"command":"team-status"}]' ]] || exit 1
  printf 'Approve team-status on %s with nonce %s?\n' "$id" "$nonce"
  IFS= read -r -p 'Type yes to sign: ' answer
  [[ $answer == yes ]] || exit 1
  message=$(mktemp ./challenge.XXXXXXXX)
  trap 'rm -f "$message"' EXIT
  printf '%s' "$line" > "$message"
  openssl pkeyutl -sign -rawin -inkey owner.pem -in "$message" | openssl base64 -A
  printf '\n'
)
```

Invoke `sign_arc_team_status` separately. Enter the independently verified ID and the exact
one-line JSON array without the CLI prompt. Compare the displayed ID and fresh nonce with your
own pending request before confirming. Return the base64 signature only to that same local
prompt within 120 seconds of challenge issuance. Require a successful status response.
On refusal, timeout or uncertainty, discard the signature and start a fresh request.
Never sign a challenge sent by someone else.

If the signer is lost, restore and recheck the backup independently. If recovery fails or
exposure is suspected, stop using that identity and arrange independent rotation on every
affected installation. Enrollment grants no maintenance window or release approval.
