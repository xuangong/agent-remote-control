# Account-managed trusted devices

Design for a future capability. The local Mac utility does not implement or enable account trust.

## Identity and authority

Use the existing server-verified grant. For direct Google login, google-auth.ts verifies the
issuer, client, token, nonce, subject, verified email and allowlist. The stable namespace from
hosted-auth.ts covers Google, canonical issuer, client ID and subject. For main-site login
auth.ts verifies the signed ticket and the namespace covers issuer and subject. Scope both
to the configured Relay origin. Show the email as a label only. An address change under the
same admitted subject preserves identity. A different subject with the same email has no rights.

Require a current browser login, active account, configured hosted owner and exact owner subject
using access.ts requireOwner. Host visibility includes guests and cannot establish ownership.
Check the live registration of that Host, installation and generation. Reject disabled, stale,
unavailable or ambiguous authority. A command-line grant cannot enroll a browser. Standalone
workbenches keep their existing account-free behavior. Never invoke hosted enrollment there,
even though requireOwner alone permits any subject when ownerSubject is absent.

## First use and ordinary operation

1. Settings → Trusted devices shows the current account, the initiating device, eligible owned
   installations, registration status and a **Trust this device** action. Request explicit consent
   once on a new device. Frequency and a successful sign-in never create trust.
2. Bind a fresh device public key and proof of possession to a single-use, short-lived enrollment
   challenge for that account, origin, Host, installation, generation and permissions. Require a
   trusted local confirmation of the displayed target for the first binding. A native helper must
   independently verify the authoritative result and correlate its own pending transaction.
   The browser cannot supply an owner identity or arbitrary signing request. Reject mismatched
   transactions, replay and conflicting anchors. Existing trust requires independent migration.
3. Store the binding and revocation generation durably. Show the device, allowed operations,
   installations, creation and last use, and **Revoke**. Keep the initiating device distinct
   from the managed Host. Use a dedicated, origin-scoped device credential suitable for silent
   proof of possession. Do not reuse the Mac user-presence key for unattended signing.
4. On every covered action, including sensitive actions, check the current login, active owner,
   initiating device proof, active device grant, exact target, permission and current generation
   in the background. Bind the authorization to the canonical operation and arguments, fresh
   nonce, operation ID and expiry. The upgraded Controller checks an authenticated, audience-bound
   authorization with a fresh revocation check before execution. No extra dialog for a valid
   trusted device. Preserve independent release, recovery and operation-specific preconditions.
5. Revoke atomically, audit the decision and reject pending and subsequent uses, including after
   reconnect or restore. Expired login requires sign-in. A lost key, revoked device, identity
   change, Host transfer or installation change requires new enrollment. Never transfer trust by
   login, silently downgrade to local mode or automatically replay uncertain operations.

## Migration and acceptance

Controller 0.3.66 and 0.3.67 only pin a local SPKI at startup. local-owner.ts requires an
Ed25519 signature over installation, one-use nonce and exact request within 120 seconds.
The saved connection has no authenticated owner assertion. A login, device pairing or local
Keychain item cannot substitute for that signature. Show **Upgrade required** for account
trust on legacy devices. Preserve the independent path and its existing verification.

Ship a versioned capability with Relay enrollment, list, revoke and action authorization,
durable scoped storage and revocation records for both Relay backends, Controller verification,
Settings and a device credential provider. Update protocol schemas, replay, fixtures and
compatibility metadata together. Roll out only after mixed-version tests and real-transport
checks for two owners, shared Hosts, reused emails, stale sessions, swapped installations,
revocation during execution, offline recovery, replay, cancellation and repeated authorized
operations without additional prompts. Verify the standalone workbench independently.
