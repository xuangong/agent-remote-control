# Main-site API and data contract

Here, **main site** means the account/login authority at `AGENT_REMOTE_ISSUER`.
It can retain its own login methods and database. To integrate an existing site,
implement the main-site contract below; setting its URL alone does not add these
APIs. Google mode bypasses this integration completely.

This contract applies only to `AGENT_REMOTE_AUTH_PROVIDER=mainsite`; direct Google login needs none of it. See [Main-site setup](self-hosted-deployment.md#main-site-setup) for the Relay side.

A qualifying main site must own stable user identities and revocable login
sessions, issue signed Relay login tickets, answer Relay renewal/account-status
requests, and authenticate those service requests. Disabling an account or
revoking a login must affect those checks. Host sharing and model-key issuance
are optional extensions; neither a model proxy nor a particular main-site
framework, database or Google login implementation is required.

**Required login and authority APIs**

The Relay starts login by creating a five-minute browser-bound challenge and
redirecting to the main site. The main site authenticates its own user, issues a
Relay-specific ticket, and returns the browser to the Relay. Agent traffic then
flows directly between browser, Relay and Host.

| Main-site endpoint | Caller and input | Required behavior/output |
| --- | --- | --- |
| `GET /agent-remote` | Browser; query `challenge`, optional `host`, optional `reauthenticate=1` | Authenticate an enabled user. Preserve the validated challenge/Host through login. Without a challenge, redirect to the configured Relay's `/auth/login` to obtain one. `reauthenticate=1` must perform a real authentication step. |
| `POST /api/agent-remote/launch` | Main-site authenticated browser; JSON or form `{challenge, host?}` | Recheck the user/login, bind the ticket's `nonce` to the 43-character base64url challenge, then redirect a form caller with 303 to `RELAY/auth/callback?host=...#ticket=...` (omit `host` when absent). JSON callers receive `{launchUrl, expiresAt}`, with `expiresAt` an ISO date string. The browser launch page can submit this endpoint automatically. |
| `POST /api/agent-remote/renew` | Relay service proof; JSON `{continuation}` | Check the original login still exists, is unexpired/unrevoked, belongs to the same user, and that user is enabled. Return `{active:true, subject, expiresAt, validUntil, authenticatedAt, profile?}`. |
| `POST /api/agent-remote/user-status` | Relay service proof; JSON `{subject}` | Check the account independently of any browser login. Return `{active:true, subject, validUntil}` for an enabled account. This keeps Hosts paired when a browser logs out. |

The launch endpoint's authentication belongs to the main site, which can use its
own login session format. Model API keys are not browser login evidence. Authenticate the caller
server-side; do not accept a user ID supplied by the browser as its identity.
Cookie-based launch requests require the exact main-site `Origin`; reject foreign
origins and arbitrary callback/return URLs. Keep the callback at the configured
Relay origin and carry the ticket in the URL **fragment**, not the query string.

The ticket is an HS256 JWT with the exact header
`{"alg":"HS256","typ":"arc-relay+jwt"}` signed with the shared secret:

| Claim | Meaning |
| --- | --- |
| `iss`, `aud` | Exact main-site origin and Relay origin, respectively. |
| `sub` | Stable account ID; use 1–256 characters to fit login, authority and sharing APIs. Never an editable display name. |
| `nonce` | The unchanged Relay challenge, not a main-site-generated replacement. |
| `jti` | Unique non-empty ticket ID, at most 128 characters. |
| `iat`, `exp` | Integer Unix **seconds**. Ticket lifetime must be positive, at most 900 seconds, and not exceed the original login expiry. |
| `continuation` | Opaque, revocable handle for the original login, at most 6000 characters. Include it for renewable access. |
| `sessionExpiresAt` | Original login expiry in Unix **milliseconds**; include together with `continuation`. |
| `authenticatedAt` | Actual credential-verification time in Unix **milliseconds**. Preserve it during launch and renewal; do not replace it with the current time. |

The Relay validates and consumes the browser challenge, then calls `renew`
before creating renewable browser access. A signed ticket alone is insufficient
for the full experience. `authenticatedAt` is needed for sensitive operations;
legacy sessions without that evidence must reauthenticate rather than invent it.
The optional renewal `profile` is `{name, email?}` for display only.

For `renew` and `user-status`, `validUntil`, `expiresAt` and `authenticatedAt` use
Unix **milliseconds**. Return a short authority lease (`validUntil` no later than
now + 120 seconds, also capped at login expiry for `renew`). The returned subject
must agree with the original grant/request. Use **401/403** for expired, revoked
or disabled access and **503** for temporary authority/storage failure. A 200
response with `active:false` is not a denial response in this protocol. The Relay
uses a five-second request deadline, does not follow redirects, and treats
malformed responses/network errors as unavailable rather than renewing access.
While the authority is unavailable, access it last confirmed stays usable for up to
15 minutes after that confirmation, so a short authority outage does not disconnect
Hosts and browsers; a 401/403 still ends access immediately. Set
`AGENT_REMOTE_AUTHORITY_OUTAGE_GRACE_MS` (0 to 3600000) on the Worker to change
that window; 0 restores the previous behaviour of ending access with the lease.

Server-to-server requests carry `Authorization: Bearer <proof>` and JSON with no
browser Cookie or Origin. Verify HS256 with exact JWT header
`{"alg":"HS256","typ":"arc-relay-service+jwt"}` and claims:

```text
iss = Relay origin
aud = main-site origin
op = renew | user-status | host-key | revoke-host-key
bodyHash = base64url(SHA256(exact UTF-8 request body bytes))
iat, exp = integer Unix seconds; lifetime at most 60 seconds
```

Validate signature, direction, operation, body hash and expiry. Do not reuse the
browser-ticket verifier for service proofs. Return authentication/key responses
with `Cache-Control: no-store`. The Relay sends no service-proof `jti` in this
direction; downstream key mutations must be idempotent by their business identity.
The shared secret grants mutual service trust; keep both sites in your trusted
administrative boundary.

**Optional main-site features**

| Feature | Additional APIs and behavior |
| --- | --- |
| Main-site Host list and sharing UI | Implement authenticated `GET /api/agent-remote/hosts`, `GET /api/agent-remote/hosts/:hostId/shares`, `PUT` on that shares path with `{email, sessionLimit}`, and `DELETE` with `{email}`. Resolve emails to canonical user IDs server-side. |
| Forward sharing operations to Relay | Your backend calls the **Relay's** `POST /gateway/control` with `{subject, operation, hostId?, targetSubject?, targetLabel?, sessionLimit?}`. Operations are `hosts`, `shares`, `share`, `revoke-share`; this endpoint is not hosted by the main site. |
| Model key + CLI setup (currently labeled **Gateway token + CLI setup** in the UI) | Implement `POST /api/agent-remote/host-key` with `{subject, hostId, hostName}` and operation-bound Relay service proof. Return `{apiKey, keyId, baseUrl, model}`, with `baseUrl` exactly `AGENT_REMOTE_ISSUER + "/v1"`. For this optional feature, your main site must also provide the model API and usable upstream credentials at that address. |
| Revoke an issued Host model key | Implement `POST /api/agent-remote/revoke-host-key` with the same identity body and matching proof operation; return `{ok:true}` idempotently, including when no key exists. Persist revocation so a delayed/repeated issuance cannot resurrect the key. |

For main site → Relay control, use a separate HS256 header
`typ=arc-gateway-service+jwt`, reverse `iss`/`aud`, set `op=control`, and include
the exact `bodyHash`, `iat`, `exp` (at most 60 seconds) and a fresh `jti` of
16–128 characters. Relay rejects replayed proofs and enforces Host ownership.
Use the main site's user session and same-origin checks for browser mutations;
share creation/editing requires authentication within ten minutes. Resolve the
recipient from your live account store and keep session creation limits within
0–10000. Grants and cumulative usage are stored by Relay; revoking/regranting a
share does not reset usage. See [sharing semantics](current/agent-remote/gateway-relay.md#shared-hosts-and-session-creation-allowance).

An authentication-only main site can support **Host only** with the required
login/authority APIs and leave native model credentials on Hosts. However, current
`mainsite` mode advertises model-key setup/control capabilities without probing each
main-site endpoint; there is no separate environment switch to hide them. A partial
integration must document unsupported features and use Host only. Full main-site
feature parity requires the optional endpoints as well; returning a fabricated
key or unconditional success is not a valid substitute.

**Data the main site must retain**

| Data | Required guarantees |
| --- | --- |
| Accounts | Stable, non-recycled subject ID; enabled/disabled state; display name and optional email. Sharing additionally needs canonical email-to-user lookup. |
| Login sessions | User binding, stable session identity, expiry, revocation and original credential-verification time. Renewal must query this authoritative state, not merely decode an old ticket. |
| Continuations | Unguessable handle mapped to original session identity, user, issuer, Relay audience, expiry and authentication time. Store a hash of the handle; revoke it when the original session is removed. Recreating a login must not revive old handles. The reference implementation uses `arc2_` plus 32 random bytes encoded as base64url; Relay treats it as opaque. |
| Authentication challenges | Your own OAuth/reauthentication state, browser binding, expiry and one-time consumption when those flows are used. The Relay independently stores its own launch challenge; never replace that challenge with your OAuth state. |
| Optional Host model keys | Unique binding `(owner subject, Relay origin, Host ID)`, credential/key ID, atomic issuance and durable revocation tombstone. Concurrent/repeated requests reuse the key; a revoked binding cannot silently issue a replacement. |
| Deployment trust | Canonical issuer/Relay origins and shared signing secret in your runtime secret store. Preserve these with backups and planned migrations. |

These are data semantics, not mandatory SQL table names or a database product.
The main site does not need a copy of Relay's Host bindings, browser cookies,
pairing keys, bot and session state, shares or usage ledger. Relay owns that application
state in its volume/Durable Object. Native session history and workspaces remain
on the Hosts; transcript traffic does not pass through the main site.

Implementation references: [ticket validation](../packages/agent-relay-core/src/auth.ts),
[authority requests](../packages/agent-relay-core/src/authority.ts),
[browser-session renewal](../packages/agent-relay-core/src/sessions.ts),
[sharing control](../packages/agent-relay-core/src/control.ts) and
[Host-key setup](../packages/agent-relay-core/src/host-bootstrap.ts).
Before enabling a custom main site, verify login/callback, expiry/logout, disabled
users, authority outages and recovery, and Host pairing/reconnect against both
services. Exercise sharing and key revocation too if you expose those features.
