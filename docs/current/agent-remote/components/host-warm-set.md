# Keeping the Host side ready
Module: `packages/agent-relay-core/src/warm-set.ts` (the ranking), `warm-facts.ts` (the facts it reads), `host-warm.ts` (what each Controller is told, and when); `packages/agent-controller/src/session-core/warm-policy.ts` (admission and pressure), `warm-keeper.ts` (starting, backoff, the cap), `shown-sessions.ts` (the exemption from idle release); `packages/agent-client/src/client/sync-meter.ts` and `conversation-sync.ts` (what the page says and measures).

| Clauses | Gaps when written | Closed by a test | Not tested, with the reason |
|---:|---:|---:|---:|
| 20 | 20 | 20 | 0 |

A session opened only when the person clicks it costs a cold native resume of 1 to 11 s. The system keeps the sessions the person is likely to open resident on their Host ahead of time, and a page never waits for a resume it does not need. The Relay decides which sessions, from state it already holds; each Controller keeps them within a memory budget. Nothing here adds a source of truth: the set is derived and rebuilt from session states, the bot roster, routines, pending questions and what pages show.

## What the Relay ranks
- W1. A candidate is a binding of the Host that is the owner's own main session: not a native child and not a session another user created. Nothing leaves `warm-facts.ts` but the session key, its agent id and the figures below (no title, preview, path or text).
- W2. The kinds, best first: `busy` (a turn runs, or an approval or question waits for the person), `bot` (a standing bot's main session), `routine` (a session whose routine is due within 15 minutes, or overdue), `recent` (a page shows it, or it had activity within 24 hours for a bot's session and 2 hours for a plain one), `sub` (a sub-session whose bot is in an earlier kind). A running sub-session is `busy` whoever its bot is. Anything else is left out.
- W3. Within a kind the order never depends on the order the facts came in: for bots, the one whose routine is due first, then the primary bot; then the more recently active; then the session key. `sub` follows the order of its bots. At most 64 members are named.
- W4. A session a page shows counts as active whatever its last activity; a session a page stopped showing keeps the time it was last shown (in memory, rebuilt from the next shown set) as activity. Activity is the latest state change, update or reply the Controller reported.
- W5. A standing bot's main session is ranked even when it has never been opened and has no journal head: opening it for the keep-warm set attaches it, and the attach publishes its journal (see W17).

## What each Controller is told
- W6. The set rides on `journal_shown`: `warm { members: [{ sessionKey, agentId }], limit }`, best first, only to a Controller that asked with `journalWarm=1` on a connection that has `journalShown`. A message with `warm` to a Controller that did not ask ends its connection; a member repeats no session; at most 64 members and a limit from 0 to 64. `agentId` is the public id the Relay bound the session to, so a Controller that just started attaches it without a page asking.
- W7. The Relay sends the set at registration, when the shown set changes, a second after a state report changes, when the owner changes the limit, and every minute while the Controller is connected, so a routine coming due and activity ageing out are seen without an event. A set equal to the last one sent on the connection is not sent again.
- W8. The owner reads and sets the limit per Host (`GET` and `PUT /v1/remote/hosts/<id>/warm`, `{ limit }` from 0 to 64): the default is 8, 0 turns warming off, only the owner may change it, and the Controller is told at once. The limit is saved with the Host and survives a registration.

## What each Controller keeps
- W9. The first `limit` members that are not unavailable (retry not due, or capped) and not shed are admitted. An admitted member is exempt from idle release exactly as a session a page shows is (Codex included): the exemption is the same mark (`shown-sessions.ts`).
- W10. Members start in rank order, at most two at a time, counting those already starting; the next starts as soon as one is resident. Nothing starts before the Controller is connected to the Relay, and after a restart the whole set is resumed this way instead of all at once.
- W11. Warming starts only while free memory is at or above 15% and the Host is not overloaded (the 0.3.33 summary's load: free memory under 10% or CPU over 85%); an unknown free memory is room. Under pressure nothing starts and the one lowest-priority resident member that is not busy is released, one per pass; a member with a running turn or a pending interaction is never released. After a release nothing starts for 60 s, and the member is not admitted again until the pressure is gone.
- W12. A resident member past the limit (the owner lowered it) that is not busy is released, lowest priority first. A member the keeper released is not counted as an exit.
- W13. A resume that fails, or a resident member that disappears by itself (a native exit), is tried again after 5 s, doubling to 10 minutes. A member resident for two minutes has no failures. After five failures the member is capped, one `warm_failed` incident (`warm_resume_failed`, the session and its provider, no content) is recorded, and it is left alone until the Relay drops it from the set.

## The page does not wait
- W14. For a session the Relay reads from its journal (smart reading on, a journal head), the attach answers at once with the agent id: the Controller attaches in the background, also when the Host is away or its resume is held. A takeover, a child, a session the Relay does not know and a session without a journal head take the ordinary attach and wait for the Host. A refusal of the CLI reaches the page through the stream's notice, not through the attach.
- W15. A page that negotiated `preparing` is told in the session control state that the Controller is starting the runtime, when the start has lasted 250 ms, and when it is ready. The state changes nothing else: the page stays connected, takes control and sends; the send waits for the runtime in the journal-served stream's existing held queue and is delivered when it is ready. A page that did not ask is never told (an older page decodes the state strictly), and no Controller sees the flag. The page and the Relay deploy together, so a page meets a Relay that does not know the flag only for the instant of a deploy: that Relay refuses the field and ends the channel with 1008, and the channel pool then negotiates again without it (`NEGOTIATES_PREPARING` is true; seams S3 records production's refusal and plays the retry).
- W16. The header says one of four words, apart from each other: `Syncing…` (rows are the device's copy, not yet confirmed by the Relay's first page), `Computer offline` / `电脑未连接` (the same, while the computer is away), `Preparing…` / `正在准备…` (the conversation is read and the runtime starts) and the device-offline words. Preparing leaves the composer and requests usable.
- W17. Warm members are attached by the Controller, so a bot's main session that lacked a journal head gets one when it is attached (the attach opens its journal); the Relay does not reconcile heads itself.

## What the person sees and what is counted
- W18. The computer page's live panel says "Sessions kept ready N/K", with how many are starting and how many were given up on; off says so. Settings → Computers → Host (owner only) turns warming off or sets K from 1 to 64, in English and Chinese.
- W19. The open stats (`host incidents stats`, the computer page) gain `warmHits` and `warmHitRate`: an open that never started the native session found it resident. A session open that did start it is cold.
- W20. The page measures each "Syncing…" and, when one passes 5 s, reports `sync_slow` through the incident report path: the duration and the stage it waited on most (`first_page`, `attach` or `connection`), the agent id and a fresh request id, nothing else. A Host that cannot take reports or is lent to the reader is not asked.

| Clause | Test(s) that prove it |
|---|---|
| W1 | `warm-facts.test.ts` > "takes only bindings of this Host that are the owner's own main sessions", "never carries a title, a path, a prompt..." |
| W2 | `warm-set.test.ts` > "rankWarmSet order of the five kinds", "recency windows", "routines", "sub-sessions" |
| W3 | `warm-set.test.ts` > "is the same whatever the order...", "ranks the more recently active first...", "puts the bot whose routine is due first...", "rankWarmSet bound" |
| W4 | `warm-set.test.ts` > "treats a session a page shows now as active..."; `warm-facts.test.ts` > "counts a session a page shows now, and the last time one was shown, as activity" |
| W5 | `warm-set.test.ts` > "ranks ... a standing bot" (the `bot` kind needs no activity); `warm-facts.test.ts` > "marks a standing bot..." |
| W6 | protocol `remote-host-journal.test.ts` > "the keep-warm set riding on the sessions pages show"; `remote-host-uplink-journal.test.ts` > "the keep-warm set on the Host uplink" |
| W7 | `broker-warm-set.test.ts` > "sends the default limit...", "sends an unchanged set once..." |
| W8 | `broker-warm-set.test.ts` > "lets the owner read and set the limit per Host..."; `WarmSessions.test.tsx`; `directory-client.test.ts` > "how many sessions a Host keeps ready" |
| W9 | `warm-policy.test.ts` > "planWarm admission"; `shown-sessions.test.ts` > "the sessions the Controller keeps warm" |
| W10 | `warm-keeper.test.ts` > "warm keeper after a restart"; `host-warm-set.test.ts` > "resumes the members in rank order two at a time...", "waits for the Relay connection..." |
| W11 | `warm-policy.test.ts` > "planWarm pressure"; `warm-keeper.test.ts` > "warm keeper under pressure" |
| W12 | `warm-policy.test.ts` > "limit lowered below the resident count"; `warm-keeper.test.ts` > "a member released because the limit was lowered is not counted as an exit" |
| W13 | `warm-policy.test.ts` > "retryAfterMs"; `warm-keeper.test.ts` > "warm keeper after a native exit" (all four); `observability.test.ts` > "captures a warm resume that failed until its cap..." |
| W14 | `broker-journal-attach.test.ts` > "answers the attach of a journal-served session while the Controller holds its resume...", "...while its Host is away...", "tells the page why the CLI refused...", "does not answer for a session without a journal head..." |
| W15 | `session-control.test.ts` > the `preparing` rows; `session-channel-transport.test.ts` > "a Relay that does not know negotiate.preparing"; seams S3 `release-skew.integration.test.ts` > "against production, a page whose negotiate with `preparing` is refused asks again without it..."; `broker-journal-attach.test.ts` > "tells the page the Controller is preparing...", "keeps the page connected while the Controller prepares...", "does not tell a page that did not ask..."; `agent-e2e/flows/e33-warm-set.e2e.ts` |
| W16 | `conversation-sync.test.ts`; `AssistantTopBar.test.tsx`; component spec `conversation-sync.spec.ts` > "says Preparing apart from Syncing...", "says the computer is not connected..." (Chromium and WebKit, desktop and phone, English and Chinese) |
| W17 | `broker-journal-attach.test.ts` > "tells a page that opens a session the Controller has not attached yet..." (the shown session is attached by the Relay); `host-warm-set.test.ts` > "finds the member resident when the page opens it" |
| W18 | `machine-status.test.ts` > "machine status keep-warm figures"; `MachineStatusPanel.test.tsx` > "the sessions kept ready ahead of the person"; component spec `host-maintenance.spec.ts` > "shows how many sessions the computer keeps ready..." |
| W19 | `incident-store.test.ts` > "counts the opens that found the runtime already resident..."; `observability.test.ts` > "records an open that never started the native session as a warm hit..." |
| W20 | `sync-meter.test.ts`; `incident-report.test.tsx` > "the report of a slow Syncing"; `observability.test.ts` > "records a slow Syncing a page reports..."; protocol `session-incident.test.ts` > "refuses a slow-sync report..." |
