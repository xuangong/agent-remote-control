# ARC Owner Setup for Mac

For compatible official updates on a personal Mac, see [one-time browser approval](account-owner-enrollment.md#first-use-on-a-personal-computer). It uses the current login and leaves local signing separate.

## When to use this assistant

Use the signed Mac assistant for a personal, account-managed Controller with no local
owner key yet. You need a running installation with its published launcher and local
access to the Mac. The source builds here are for maintainers. A signed and notarized
distribution is pending. A browser cannot install the public key or authorize a local
signature.

The assistant uses a device-only software Ed25519 key on the same Mac login as the
Controller. The private key enters app memory. Another process under this login
could change files or interfere with the interface. Keychain access controls apply
to the key, with no Secure Enclave or independent recovery guarantee. If you need
independent approval or a portable signer, use [offline first use](owner-first-use.md).
If you already have a signer, keep it and follow its existing procedure. This app
will never replace a public file or import a private key.

## Controller 0.3.66 with an unresolved 0.3.67 update

Keep the original Mac login, running service, installation, connection and records.
An idle local status can coexist with an unknown Relay operation. The assistant
therefore routes **all 0.3.66** installations to a registration-only check. It
cannot confirm an ordinary upgrade on this version. An installation outside the
exact completed 0.3.66 and pending 0.3.67 case needs independent review. The
[offline procedure](owner-first-use.md) remains available for ordinary installations
after the operator has established that there is no pending update.

After a signed release of the assistant, follow these steps with the independent
operator present. The operator must first preserve the live evidence described
[below](#independent-observation-for-mac-registration).

1. Open **ARC Owner Setup**, choose the existing installation and select the
   operator's private observation folder. Type the full SHA-256 supplied through
   the independent channel. If it or the signed retention receipt is unavailable,
   stop here. Do not start a second installation.
2. Compare the Host, installation, folder, pending operation, old connection and
   kernel boot with the operator's record. Choose **Register public key** and
   authenticate in the foreground with Touch ID or the Mac password. An existing
   public file stays untouched. A cancellation or failed recheck can leave a
   device-only signer in Keychain. Preserve it for the same installation.
3. Record the displayed public fingerprint and receipt digest independently.
   The running process still has its original trust state. Registration ends
   here, with no restart, installation, retry, new update request or browser grant.
   If the app closed after writing the file, independently check its fingerprint
   before taking any other action.

Keep the old operation unresolved. Only the
[independent recovery procedure](team-maintenance.md#isolating-an-unresolved-0366-to-0367-update)
can authorize the separately controlled outage, isolation, cold boot, recovery
seal and fresh operation. Preserve the new public file, original successful
receipt and the entire captured state through that process. Only after an approved
new release such as 0.3.70 is running can the browser register its own permission.

## Independent observation for Mac registration

Use the [owner observation gateway](owner-restart-evidence.md) over a protected
local bridge to an independent authority. The app makes GET requests only.
It neither issues an archive receipt nor supplies an observation service.
The same-login Mac software can interfere with local files and the observation
bridge. The operator must independently enforce exclusivity, revocation, writer
coverage, the physical machine mapping and custody of both archives. Do not give
the independent evidence signing keys to this Mac or use the app as a recovery witness.

Before any key is created, retain the exact UTF-8 JSON bytes of
`{request,anchors:{retained,bridge}}` in the independent immutable archive. Use the
canonical base64 Ed25519 SPKIs of the archive time witness and the independent
response signer, respectively. Deliver the lowercase
SHA-256 of these bytes to the owner independently as the approved capture digest.
Never obtain this pin from the same folder, Controller or chat. The Mac request
uses these fields.

- Set `domain` to `arc-mac-owner-retained-v1`, with a fresh `attemptId`, the
  reviewed `machine` digest, `hostId`, `host` and `installation` as used by
  recovery. The last two are SHA-256 of JSON.stringify of a one-element array
  containing the Host ID or installation ID, respectively.
- Preserve the exact open `generation`, `completedUpdate` and `pendingUpdate`
  from the original maintenance inventory. Keep the original `oldConnection`
  from the protected recover-team read. Both bindings must name the same
  installation and the original official revisions. Include the prior update
  head's exact byte digest as `headDigest`.
- Preserve the live kernel `boot` from kern.bootsessionuuid, canonical
  `stateDir`, absolute `node` and `launcher` paths, exact `launcherDigest`,
  `serviceUid` and `writers` with launcher PID, controller PID, children and
  process groups as required for the later recovery request. The app checks the
  running commands, parent, groups, private management socket and reviewed
  launcher against the local installation. The operator must also retain the
  full inventory and independent recovery records outside that installation.

Use the existing observer.sock protocol with private directory mode 0700 and
socket mode 0600. Bind the active exclusive lease to this request and its
`configDigest` (the approved capture digest), with `currentBoot` equal to the
captured boot. The trusted epoch-millisecond window is at most 120 seconds.
After durable capture, the retention authority signs the same ordered body used
by the shutdown preflight, `JSON.stringify({domain:"arc-shutdown-retained-v1",captureDigest,at})`.
Store `JSON.stringify({body,signature})` under its digest too. Expose the canonical
base64 signature and body as `retained` through the reports endpoint. The live
inventory must expose the original connection, both bindings, Host and installation
digests, Host ID, generation, open unfenced state, pinned revision and live build.
The app compares both archives and live observations before consent, before
Keychain access and before publishing the public file. A refusal leaves the
independent recovery requirements intact. Never substitute the Linux writer
capture, local timestamps, or later post-restart reports for these records.

### Operator integration for Setup 1.3

Use matching versions of the assistant, authority and bridge. Setup 1.3 rejects
the single-anchor 1.2 capture and unsigned socket responses. Obtain a new
independently approved capture for a fresh attempt. Keep earlier archives.
The user still chooses the observation folder and enters one independently
verified digest. No new Mac account or manual certificate selection is needed.

`scripts/lib/mac-owner-authority.mjs` supplies the collector, time witness and
read-only authority. These are separate service handlers. Deploy them under
independent control outside the target login, with authenticated, bounded
connections between them. No keys, production endpoint, automatic deployment
or public listener are bundled. The operator must provide the following.

1. Provision one durable [recovery store](../scripts/lib/recovery-store.mjs)
   on the authority host with `initializeRecoveryStore` once. Keep its original
   store ID and pinned Ed25519 approval public key. Protect against rollback,
   copying and deletion. Use this same store for all leases on that machine.
   Never initialize a replacement on startup.
2. Review the physical mapping, original connection, launcher, process tree,
   installation and open maintenance inventory independently. Create a fresh
   request as above. Sign the exact UTF-8 `JSON.stringify(grant)` bytes on the
   approval service. Supply each handler with `{grant, signature, approvalKey}`,
   using a raw signature Buffer and its provisioned public KeyObject. The grant
   contains `{domain:"arc-mac-owner-lease-v1", store, machine, active, anchors}`.
   Use the active fields above and three distinct canonical SPKI entries in
   `anchors`, named `collector`, `retained` and `bridge`, all separate from approval.
   Only `retained` and `bridge` go in the Setup capture. The service lease identifier is
   SHA-256 of the signed grant bytes excluding the signature.
3. Install `macOwnerCollector(approval, ports)` on the independent collector.
   Route its returned function to the authority's `observe` port. For each
   challenge, `measure(lease)` must reconstruct the request from protected
   machine observations and the approved attempt. `inventory(lease)` must join
   the independently authenticated maintenance, live build and recover-team
   connection reads. Never echo the approved request as a measurement or trust
   a Controller-supplied snapshot. Keep evidence within 64 KiB per record.
   Supply `sign(lease, bytes)` using the collector identity.
4. Provide immutable retention outside SQLite. `append(lease, digest, bytes)`
   performs an authorized create-only write and returns the approval service's
   raw signature over UTF-8 JSON of
   `{domain:"arc-recovery-transition-v1", lease, action:"retain", digest}` in
   that order. `load(lease, digest)` returns the original Buffer. Retain the
   signed full observation, capture and signed receipt beyond lease expiry.
   Install `macOwnerTimeWitness(approval, ports)` with its own archive read
   access and durable `signOnce(lease, bytes)` using the retained identity.
   It checks both stored records before choosing the time. Connect this handler
   to the authority's `stamp` port. Fence both signing operations and every
   archive write against concurrent revocation in the backing services.
5. All three handlers require an independent, synchronized, non-regressing
   `now()` returning trusted epoch milliseconds. The two witnesses require
   `authorized(lease)` to check current exclusivity and revocation. No local
   clock or cached authorization fallback is available. Bound transport and
   service calls within the gateway's two-second request deadline.
6. Start `service = await macOwnerAuthority(file, approval, ports)` with
   `now, observe, append, load, stamp, signRead`. Provide a dedicated external
   Ed25519 signer for `signRead(lease, bytes)` with atomic revocation checks.
   It signs the UTF-8 bytes of
   `JSON.stringify(["arc-mac-owner-read-v1", configDigest, nonce, path, sha256])`
   with the full GET path including `/v1/` and the lowercase response body
   digest. The authority rechecks live evidence after signing. Record
   `service.source` and `service.receiptID` privately for later review.
7. Provision two separate TLS identities for the independent endpoint and
   the Mac bridge. In each identity supply `{cert, key, peer}` with the local
   certificate, protected TLS key and independently provisioned opposite
   certificate. Use the helpers in `scripts/lib/mac-owner-bridge.mjs`. Start
   `macOwnerEndpoint(identity, service)` on a private, operator-approved
   address with Node's `listen`. Run
   `await macOwnerBridge(directory, {identity, hostname, port})` on the Mac
   with a fixed destination matching the server certificate. Both sides
   require TLS 1.3 with mutual certificate authentication and exact peer
   fingerprints. Keep the Mac client credential scoped to read-only transport.
   Never send a signing key, controller token or Relay credential over it.

The bridge forwards only GET for active, reports, inventory and archives.
The authority exposes the reduced live inventory and only the capture and
receipt archives. Swift hashes the capture against the separately delivered
pin before using the bridge public key. Each read requires a new
`X-Arc-Nonce` and a matching base64 `X-Arc-Proof` signature. This protects
the signed content even if a local forwarder substitutes an earlier response.
It cannot prevent interference with the Mac UI, denial of service, or changes
after the last successful check. No read authorizes an update or a restart.

On revocation, block the backing services and call `service.revoke()`. Stop
both listeners before `service.close()`. A crash, lost acknowledgement or failed
acquisition after lease insertion consumes the attempt. A restart cannot reuse
the same grant. Review the retained state, wait for expiry or confirmed
revocation and obtain a newly approved attempt. Never retry an update here.

The pending drill below runs the three handlers with disposable identities,
SQLite, a simulated immutable archive, simulated machine probes and the real
loopback Relay. It checks database reopening, tampering in either copy, missing
services, nonce replay, lease expiry, revocation and changes to boot or
connection. It uses temporary TLS certificates on loopback and the real
private socket, including wrong client and server identities, disconnect,
revocation during response signing, substituted bytes and replayed signatures.
The drill needs the test certificate generator's OpenSSL command. It does
not validate an operator's actual clock, machine probes, immutable storage,
network configuration or key custody.

## First update from Controller 0.3.67

After distribution, double-click **ARC Owner Setup** on the intended Mac with macOS
13 or newer. No terminal or OpenSSL installation is needed for the managed path.

1. Choose **Use local installation** or select the existing Controller state folder
   containing **installation-id**. Check the path, installation ID and live version.
   Choose **Set up local owner** and confirm with Touch ID or your system password.
   An existing file offers **Check local owner**. The assistant can resume with the
   same saved Keychain item after interruption.
2. Save your work. Check the installation and public fingerprint before choosing
   **Restart Controller**. This step is required only when the running process has
   not loaded the matching file. The assistant verifies the launchd label, loaded
   launcher process and KeepAlive configuration. It requests a normal stop over the
   selected private management socket and waits for a different process to confirm
   the same running build and owner key. It never replaces a job. For an unmanaged
   or unverifiable job, restart through the original service with independent
   recovery access and reopen the assistant.
3. Choose **Sign status check** to prove the running process accepts this key.
   The only signed command is a local read of **team-status**, bound to the displayed
   installation and one fresh two-minute challenge. The app discards the Team contents
   and displays the Host ID. This optional verification proves possession. Neither
   the signed read nor signing in grants permission to update.
4. On the signed-in website, open **Settings → Computers → this Host → Maintenance →
   Controller updates**. Compare the Host and review the intended official version.
   Approve the first update there once. Both old versions require a matching persistent
   public key at startup and on disk. Their update handler does not require a signed
   status read. Keep the assistant open and choose **Check running version** after the
   Host reconnects. Compare the live version and revision with the release. The app
   recognizes a new completed operation only if its version matches a newer live build.
5. Once the Controller and website support [trusted browsers](account-owner-enrollment.md),
   enable **Allow compatible official updates** under Security and compare the code
   on this Mac. This permission is separate from program selection. No trust grant
   is created by the assistant.

Cancel before a step to leave it unrequested. Canceling after enrollment keeps the saved
key and public file. After a restart timeout or a lost response, check the original
service and its current version before retrying. Reopening shows the current build and
starts a fresh comparison. Never delete a key or file to start over. On conflict,
stop and verify the original identity. ThisDeviceOnly items do not sync or migrate.
Use [independent recovery](owner-key.md#provision-and-rotate) for a lost signer.

## Build and acceptance for maintainers

On macOS with Swift 6, Node 24 and both Controller tags available locally, run from the repository root.

```sh
timeout 90 sh native/mac-owner/tests/check.sh
out=$(mktemp -d)
sh native/mac-owner/build.sh "$out"
```

For a live socket rehearsal, save the GitHub release archives for 0.3.66 and 0.3.67
as **66.tgz** and **67.tgz** in a private directory. With workspace dependencies installed,
run the following command from the repository root.

```sh
timeout 280 sh native/mac-owner/tests/live/check.sh /absolute/path/to/archives
```

The live rehearsal exercises the lower-level restart and signing primitives on
installations without a pending Relay operation. It does not invoke the AppKit
routing for a 0.3.66 installation.

For the pending-update drill, build the Node Relay with
`pnpm --filter @orchardworks/agent-relay-node... run build`. Supply a private
directory with subdirectories `66`, `67` and `70`, each containing the original
release tarball and controller-release.json. Include install.sh in `70`.

```sh
timeout 260 sh native/mac-owner/tests/pending/check.sh /absolute/path/to/releases
```

This drill starts the official 0.3.66 launcher in temporary homes with both
forms of the old success receipt, a real loopback Relay, a synthetic observer
and an in-memory signer. It checks refusal, cancellation, changed evidence,
one-time publication, preservation of the original connection and bindings,
refusal of a signed but stale capture on an idle 0.3.66 with no pending request,
and a separate 0.3.70 capability control. It never starts a login service or
uses real Keychain items. Native prompts and production authority remain
manual acceptance steps in a disposable account.

The two-version live rehearsal checks both hashes before extraction, starts disposable launcher children
on loopback and runs the real installer from 0.3.66 to 0.3.67. A test supervisor replaces
launchd. The catalog serves the pinned local archive. The 0.3.67 case stays current.
The native tests use temporary directories, in-memory signers and simulated consent.
They never link the Keychain adapter or app entry point. The build creates an app bundle for the
build architecture only. Do not distribute the raw output. Use a registered explicit app ID
`org.orchardworks.arc.owner`, a stable Developer ID Application identity, a matching provisioning
profile and signed entitlements with `com.apple.application-identifier` set to the profile's
prefix plus bundle ID, the corresponding team identifier and only that app identifier in
`keychain-access-groups`. Use hardened runtime, no debug entitlement, secure timestamp,
notarization and stapling. Inspect effective entitlements and Gatekeeper acceptance before shipment.

In a disposable macOS account with test installations, manually confirm foreground prompts,
password fallback, cancellation, Keychain lock and refusal, denied access by a different signed
app, recovery after interruption and repeated verification after an app upgrade. Test folder
selection, fingerprint display, loaded job detection, graceful stop, launchd recovery,
status verification and reconnect against each version. Verify production account and
browser trust separately. A build or mocked test cannot establish these results.

## Distribution

Run from the repository root on a Mac with Swift 6 and Apple Command Line Tools.
The distribution entry point has no signing, upload or publication action. Work
from a reviewed clean checkout. Use absolute paths. Build on the architecture
you intend to ship and name the download accordingly.

### Offline preflight

Set `TEAM` and `PREFIX` to the public Team ID and App ID prefix from the approved
Apple developer configuration. They can differ. No signing identity or credentials
are needed for these checks.

```sh
tool=native/mac-owner/distribute.sh
sh "$tool" preflight "$TEAM" "$PREFIX"
```

With no app path the command runs `build.sh` in a temporary directory. Expect
**Distribution blocked** and a nonzero exit for its ad hoc build. A fourth argument
selects an existing app. Preflight checks tools, bundle layout, displayed signature
metadata, the actual entitlement values and the presence of profile and seal files.
It never assesses trust, queries signing identities or contacts the notary service.
Only the package step can produce the distribution ZIP.

Run the fixture tests with `timeout 220 sh native/mac-owner/tests/distribution/check.sh`.
They use synthetic metadata and an ad hoc build. No app is launched.

### Release operator

1. Register the explicit Mac App ID `org.orchardworks.arc.owner` and obtain its
   Developer ID provisioning profile. Use a Developer ID Application identity on
   the authorized signing Mac. Keep private keys and notarization credentials there.
   Set `PROFILE` to the public provisioning profile path, `STAGE` to a new private
   directory path, and `OUTPUT` to a new ZIP path outside the app.

   ```sh
   tool=native/mac-owner/distribute.sh
   sh "$tool" prepare "$TEAM" "$PREFIX" "$PROFILE" "$STAGE"
   app="$STAGE/ARC Owner Setup.app"
   ```

   Preparation builds the app, embeds the profile, checks its Mac distribution
   scope, dates, team and App ID, and writes `OwnerSetup.entitlements` beside the
   app. A profile can permit the prefix wildcard. The signed app must have exactly
   one group equal to its complete App ID. Discard incomplete staging output after
   any failure.

2. In your approved signing process, sign the complete app using the generated
   entitlements, hardened runtime and secure timestamp. The following operator
   commands require separate signing and submission authority. `IDENTITY` names
   the approved Developer ID Application identity. `NOTARY_PROFILE` names a
   previously configured notary credentials profile. Stop on any failure.

   ```sh
   codesign --force --sign "$IDENTITY" --timestamp --options runtime \
     --entitlements "$STAGE/OwnerSetup.entitlements" "$app"
   sh "$tool" preflight "$TEAM" "$PREFIX" "$app"
   ditto -c -k --keepParent "$app" "$STAGE/submission.zip"
   xcrun notarytool submit "$STAGE/submission.zip" --keychain-profile "$NOTARY_PROFILE" --wait
   ```

3. Confirm Apple's **Accepted** result for that submission. Staple the ticket to
   the original signed app before creating the download.

   ```sh
   xcrun stapler staple "$app"
   sh "$tool" package "$TEAM" "$PREFIX" "$app" "$OUTPUT"
   ```

   The package step checks the Apple Developer ID Application chain, exact bundle
   and team, code seal, embedded profile and signing certificate, effective
   entitlements, hardened runtime, timestamp, attached ticket and Gatekeeper
   assessment. The system checks may need network access. The same checks run on
   the extracted ZIP before the new output file is written. Record its printed
   SHA-256. Never distribute the pre-stapling submission archive. Complete the
   disposable-account checks above on the extracted download before publication.
