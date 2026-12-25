# Trusted browsers for account-managed computers

A browser can remember two independent permissions on each computer. **Allow compatible
official updates** lets the owner start an update and restart with one click.
**Allow program selection** lets the owner choose which executable a coding agent runs.
Grant only the permissions you need on browsers and computers you control. Pairing,
credential rotation, CLI approvals and the independent local owner signature keep their
own rules.

## First use on a personal computer

Use the current Windows, Linux or macOS desktop login with a managed Controller that includes browser update
approval. Open **Settings → Account and about → Security → Trusted devices**.
Choose **Allow compatible official updates** for your computer. Compare the displayed
code and account, Host and installation with the local dialog, then
approve once. Wait for **Revoke trust** to appear. Each subsequent
**Update Host** click on that browser can install a compatible release without
a second prompt. You can revoke the permission from any signed-in browser.

When the local owner public file is absent at startup and throughout the checks,
this path needs no additional login, OpenSSL, signing app or local private
key. Other software under the same login can change local files and interfere
with approval. Use the independent owner procedure when that risk is unacceptable.
A missing browser approval on an older grant requires revocation and fresh enrollment.
A damaged or changed local owner file blocks the shortcut. Never delete that file
to enable setup. Local signed commands and ordinary updates retain their own checks.

Windows requires an interactive user session and PowerShell with PresentationFramework.
The Controller checks the owner and NTFS permissions on the approval file before
writing and at each update check. Linux requires Zenity and access to a graphical
display from the Controller process for enrollment. The file must belong to the
current user with no group or other permissions. A missing desktop, unavailable
dialog, cancellation or timeout leaves the browser unapproved. A headless computer
cannot enroll this way. Existing independent owner checks remain available.

## First registration

1. On a hosted Relay with persistent sessions, open **Settings → Account and about →
   Security → Trusted devices**. Sign in again if the last verified sign-in is over ten
   minutes old. Only your own installations are eligible. Sharing a computer does not
   let the recipient enroll it.
2. Check your account and the full Host and installation IDs. Choose the permission on
   the intended computer. Compare the code, permission, account ID, Relay and target
   with the prompt on that computer. Approve there within 22 seconds. Cancel unexpected
   prompts. The Controller needs an interactive desktop with macOS system dialogs,
   Windows PowerShell with PresentationFramework, or Linux with Zenity.
3. Wait for the grant to appear under your browser. To install the current compatible
   release, click **Update** on the computer card or **Update Host** in **Maintenance →
   Controller updates**. The Controller will restart without another prompt. Review
   multi-computer changes together before using **Update all**. For program selection
   use **Coding agents → Choose program**. The same executable checks and revision
   rules apply.

Signing out or letting a session expire stops access. Signing in to the same account
again with the same signed browser cookie and original browser key restores use of
persistent permissions. Changing accounts in this browser, removing the computer,
revoking that browser's sessions in Security or signing out all sessions removes
the corresponding trust. Use **Revoke trust** on each permission from any signed-in
browser of the account, including for a lost device. Clear stale grants before
registering again if you lost site storage. Revocation removes the shortcut. Ordinary
owner permissions, including the existing confirmed update flow, remain available.

## What the servers verify

- The authority comes from a verified Google grant (canonical issuer, client ID and
  subject) or main-site grant (issuer and subject), scoped to the Relay origin. Email
  is only a label. A live browser session and matching signed browser cookie are
  required. CLI grants, temporary tickets, Devbox and standalone workbenches do not
  participate.
- The browser keeps a non-exportable Web Crypto P-256 private key in IndexedDB per
  account and origin. A compromised browser or hostile same-origin script could still
  use that key. This is separate from the local Ed25519 signer and makes no hardware
  attestation claim. The Relay stores the public key, permission, Host, installation,
  browser ID, time and grant ID with the durable account.
- A 90-second challenge binds the origin, namespace, subject, grant, installation,
  current connection, nonce and exact action. Program selection covers provider,
  path and revision. An update covers operation ID, version, revision and SHA-256.
  The Relay and Controller both verify the signature over the versioned message.
  Only the matching Controller can redeem the one-use ticket against its own Relay.
  The Relay checks the initiating session and ownership, revalidates with the configured
  authority without outage grace and checks revocation before authorizing execution.
  Reconnecting invalidates outstanding challenges. First registration also requires
  local approval and a one-use completion from the initiating browser.
- For updates the Relay checks the latest official manifest, platform, protocol,
  version increase and Team maintenance constraints. The Controller checks its own
  release lookup against the signed target. A bridge, downgrade or clean reinstall
  cannot use this permission. The existing owner anchor, package verification,
  activation receipts and launcher rollback remain in force. A managed computer without
  a local owner file stores a private digest per approved grant, binding Relay,
  account namespace and subject, Host, installation, browser key, creation time,
  scope and grant ID. Enrollment exclusively creates the file. Admission and
  activation recheck it and the absence of an owner file. An abandoned or revoked
  grant can leave an inert digest. It cannot authorize an update on its own. Before activation the
  Controller redeems a separate one-use authorization, valid for up to ten minutes,
  on the same connection. Revocation or loss of authority before this check stops
  restart. Files already staged may remain on disk. After an ambiguous result inspect
  the running version before retrying.
- Revoking the Host removes its grants in the same commit. Revocation cannot undo
  work already authorized. Restoring stale account state can restore revoked grants.
  Invalidate restored sessions and grants before resuming access.

## Upgrade order and acceptance

The browser update path requires the new Controller to be running first.
Publishing a release cannot change older running code. For an unresolved
0.3.66 to 0.3.67 operation, preserve the existing installation and original
evidence and follow [independent recovery](team-maintenance.md#isolating-an-unresolved-0366-to-0367-update).
Enrollment cannot settle the previous operation. Never resend it.

Deploy the updated Relay and website through their normal release process. For
**0.3.66 and 0.3.67**, use the existing independently authorized installation and
restart procedure in [owner release](owner-release.md) once, preserving the installation
and approved public anchor. If the old updater lacks its required key, complete
[independent first use](owner-first-use.md) or, once distributed, the
[personal Mac assistant](mac-owner-setup.md) first. Signing in cannot bootstrap that updater. Verify that the new Controller
has reconnected, then grant only **Allow compatible official updates** if that is
all you need. The [Mac local utility](mac-owner-setup.md) is separate.

An upgraded Controller advertises both `trustedDevice=1` and `persistentTrust=1`
on the active uplink. Version 1 grants retain their original session lifetime and
program-only scope. No grant is promoted during upgrade. Revoke an older grant or
sign out before enrolling its persistent replacement.

E69 exercises Chromium and WebKit against a loopback issuer fixture, durable Node
Relay and Controller. Native consent, executable selection, release discovery,
installation and restart are scripted. Verify native dialogs, production identity
providers, the deployed Worker and real installer separately before rollout.
