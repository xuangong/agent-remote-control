# ARC Owner Setup for Mac

## Choose the right setup

**Use an ARC account to manage trusted devices?** See [account enrollment and upgrade order](account-owner-enrollment.md).
This local utility cannot verify account ownership. It has no browser, network or command signing interface.
Controller 0.3.66 and 0.3.67 still require individual signatures for protected commands.
For an independent signer usable today, follow [offline first use](owner-first-use.md).

**Local enrollment only** is an optional, weaker isolation model. It keeps a software Ed25519 key
on the same Mac under the same user as the Controller. Other processes under this user can change
local files or interfere with the interface. Keychain access control cannot protect the Controller
or its public file from those processes. The key enters the app's memory. This is neither Secure
Enclave signing nor independent recovery. This build only registers and checks the public key.
Do not enroll if you need to use the resulting key to approve a command today.

## Use a signed copy

The repository supplies source and a packaging script. A distributable signed app is pending.
After distribution, double-click **ARC Owner Setup** on the intended Mac running macOS 13 or newer.

1. Choose **Use local installation** for the default state folder, or **Choose local folder…**
   for the existing service directory containing installation-id. Compare the path and installation
   ID with the intended installation. Cancel if unsure or if an independent signer exists.
2. Choose **Set up local owner** and confirm with Touch ID or your system password. An existing file
   offers only **Check local owner**. The app never overwrites an existing file, even a broken link.
3. **Local owner verified on disk** reports the SHA-256 fingerprint. Registration requires a separate
   approved restart to take effect. The app does not restart the Controller or test live status.

Cancel before authentication to leave setup unchanged. If interrupted, reopen the same app on the
same installation. It reuses the saved Keychain entry if present and checks any existing file.
On conflict, stop and verify the installation independently. Never delete the file or Keychain item to retry.
ThisDeviceOnly items do not sync or migrate. If the signer is lost, use
[independent recovery and rotation](owner-key.md#provision-and-rotate). A new login cannot recover it.

## Build and acceptance for maintainers

On macOS with Swift 6, Node 24 and both Controller tags available locally, run from the repository root.

```sh
timeout 90 sh native/mac-owner/tests/check.sh
out=$(mktemp -d)
sh native/mac-owner/build.sh "$out"
```

The native test uses a temporary directory, an in-memory signer and simulated consent.
It never links the Keychain adapter or app entry point. The build creates an app bundle for the
build architecture only. Do not distribute the raw output. Use a registered explicit app ID
`org.orchardworks.arc.owner`, a stable Developer ID Application identity, a matching provisioning
profile and signed entitlements with `com.apple.application-identifier` set to the profile's
prefix plus bundle ID, the corresponding team identifier and only that app identifier in
`keychain-access-groups`. Use hardened runtime, no debug entitlement, secure timestamp,
notarization and stapling. Inspect effective entitlements and Gatekeeper acceptance before shipment.

In a disposable macOS account with test installations, manually confirm foreground prompts,
password fallback, cancellation, Keychain lock and refusal, denied access by a different signed
app, recovery after interruption and repeated verification after an app upgrade. Test folder
selection and fingerprint display against each version. Keep live account, device trust and
restart acceptance separate. A build or mocked test cannot establish these results.
