# Trusted browsers for account-managed computers

A trusted browser can change the executable of a coding agent on a selected computer
without signing in again while its current login is valid. This is the only permission
in version 1. Choosing an executable determines which program runs. Only trust browsers
and computers you control. Pairing, credential rotation, CLI approvals, permission
changes, release safeguards and the independent local owner signature keep their own rules.

## First registration

1. On a hosted Relay with persistent sessions, open **Settings → Account and about →
   Security → Trusted devices**. Sign in again if the last verified sign-in is over ten
   minutes old. Only your own installations are eligible. Sharing a computer does not
   let the recipient enroll it.
2. Check your account and the full Host and installation IDs. Choose **Trust this browser**
   for the intended computer. Compare the code, account ID, Relay and target with the
   prompt on that computer. Approve there within 22 seconds. Cancel unexpected prompts.
   The Controller needs an interactive desktop with macOS system dialogs, Windows
   PowerShell with PresentationFramework, or Linux with Zenity. A headless installation
   can still use the existing recent sign-in path.
3. Wait for this browser to appear with its expiry. Open **Settings → Computers → Coding
   agents → Choose program** on that computer. The same executable checks and revision
   rules apply. The browser proves each selection in the background.

Use **Revoke trust** from any signed-in browser under the same account. For a lost
device, also sign it out in Security. Revoking trust removes the extra permission.
An independently recent login still has its ordinary permissions. Sign-out, session
expiry, clearing site storage, changing accounts or replacing an installation may require
fresh enrollment. Revoke a stale grant before enrolling again. A new sign-in does not
inherit a different login's trust, even in the same browser. Reopening the app or reloading
the page with the original login and device key requires no new enrollment.

## What the servers verify

- The authority comes from a verified Google grant (canonical issuer, client ID and
  subject) or main-site grant (issuer and subject), scoped to the Relay origin. Email
  is only a label. A saved browser session and matching signed browser cookie are
  required. CLI grants, temporary tickets, Devbox and standalone workbenches do not
  participate.
- The browser keeps a non-exportable Web Crypto P-256 private key in IndexedDB per
  account and origin. A compromised browser or hostile same-origin script could still
  use that key. This is separate from the local Ed25519 signer and makes no hardware
  attestation claim. The Relay stores the public key, permission, Host, installation,
  time and grant ID with the durable session on both storage backends.
- A 90-second challenge binds the origin, namespace, subject, grant, installation,
  current connection, nonce and exact action (including provider, path and revision).
  The Relay and Controller both verify the signature over the versioned message.
  Only the matching Controller can redeem the one-use ticket against its own Relay.
  The Relay checks session and ownership, revalidates with the configured authority
  without outage grace and checks revocation before authorizing execution. Reconnecting
  invalidates outstanding challenges. First registration also requires local approval
  and a one-use completion from the initiating browser. No arbitrary signing endpoint
  or CLI prompt forwarding is involved.
- Revoking the Host removes its grants in the same commit. Revocation blocks outstanding
  requests that have not been authorized at redemption. It cannot undo work already
  admitted. After an ambiguous result, inspect current settings before trying again.
  Do not restore stale login state from backups. Invalidate restored sessions before
  resuming access, since restoration can predate a revocation.

## Upgrade order and acceptance

Deploy the updated Relay and website through their normal release process. Then install
a Controller release containing the new capability, preserving the installation and
approved public anchor. Use the existing independently authorized installation and
restart procedure in [owner release](owner-release.md). If the old updater lacks its
required key, use [independent first use](owner-first-use.md) or the approved local
installation process. Signing in does not bootstrap that updater. Versions 0.3.66 and
0.3.67 cannot redeem device trust. Their existing signature and restart requirements
remain. An upgraded Controller advertises `trustedDevice=1` at uplink connection time.
The Relay sends the new Host-only POST only on such a connection. No device is enrolled
during upgrade. The [Mac local utility](mac-owner-setup.md) is optional and separate.

E69 exercises a real browser, issuer fixture, durable Node Relay and Controller on
loopback with scripted native consent and executable selection. Native prompt behavior,
production identity providers and the deployed Worker require separate acceptance.
