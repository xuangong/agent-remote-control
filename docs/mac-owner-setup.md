# ARC Owner Setup for Mac

For compatible official updates on a personal Mac, see [one-time browser approval](account-owner-enrollment.md#first-use-on-a-personal-mac). It uses the current login and leaves local signing separate.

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

## First update from Controller 0.3.66 or 0.3.67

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

The rehearsal checks both hashes before extraction, starts disposable launcher children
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
