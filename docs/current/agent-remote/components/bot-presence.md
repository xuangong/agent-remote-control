# Bot presence
Module: `agent-remote-protocol/src/bot-presence.ts` (the one rule, the record and its limits), `testing/bot-presence.vectors.ts` (the table both sides read); `agent-relay-core/src/presence-facts.ts` (the Relay's facts), `presence-ledger.ts` (transitions, episodes), `presence-service.ts` (refresh, record, actions), `team-routes.ts` (the two routes), `host-warm.ts` (commands); `agent-controller/src/session-state-publisher.ts` (residency, open failure and stale request as facts), `session-core/open-failures.ts`, `session-core/warm-keeper.ts` (commands); `agent-client/src/presentation/bot-presence.ts` (the page's facts and words) and `client/session-states.ts` (what the page holds of residency).

| Clauses | Gaps when written | Closed by a test | Not tested, with the reason |
|---:|---:|---:|---:|
| 15 | 14 | 14 | 1 |

A bot shows one state like a contact in a chat list, and the Relay keeps how it changed. The state is derived from facts the system already holds plus one new per-session fact, whether the runtime is resident; nothing here is a source of truth, so the record is rebuilt from the next reports after a Relay restart.

## The state
- P1. `derivePresence` is the only rule. The Relay (to record transitions) and the page (to draw dots and words) call it with the facts each reads from its own sources, so they agree by construction. Both sides' tests read `BOT_PRESENCE_VECTORS`: the page through `clientFacts`, the Relay through `worldOf` (rows the Relay cannot hold, such as a Host away with a live turn, are the page's only).
- P2. Priority, first match wins: needs you (a pending approval or question); offline for a reason that is not the session's (uninstalled, reconnecting, Host offline, provider missing); working (a turn runs); offline because the session cannot be opened; online (the runtime is resident); dormant (it is not). Residency not reported yet is no presence.
- P3. Offline is not dormant. A dormant bot can be woken: opening it takes a few seconds of preparing. An offline bot cannot be woken now. `reconnecting` is offline with its own words while the Host's grace lasts (0.3.32); the other reasons are `host_uninstalled`, `host_offline`, `provider_unavailable` (the Host does not offer it: not found or switched off) and `open_failed` with the code of the failure.
- P4. The reason clears by itself with its cause: the Host returns, the provider is found, or an open works (the Controller forgets the failure, `open-failures.ts` O1). A resident runtime is never offline for an old failure.
- P5. Paused and Resting. The Resting mark (the person's `asleep`) and a pause of unattended work are not presence: presence is derived as if they were absent, and the mark sits beside it (a resting bot is dormant until woken, and online once it is). `list_bots` and `read_bot` keep `paused` as their `status` because their reader decides whether to wait; they add `presence` beside it, so a paused bot shows both.

## What the Controller reports
- P6. Each session state carries, when the Relay acknowledged reply facts (`sessionStates: 2`), `resident` (the native runtime is open now: warm or in use), `openFailure` (the code of the open that failed and has not been followed by one that worked; a keeper-capped member counts) and `staleWaiting` (`waiting` with nothing pending at the CLI). They are sent on change only, with the state, never to pages (`resident` and `openFailure` reach pages that asked for reply facts; `staleWaiting` never) and cleared with the Host's states when it goes offline.
- P7. A session the confirmed Host does not list is not resident (`SessionStateStore.residency`); a Host away or unconfirmed has no residency.

## What the Relay records
- P8. The ledger records a transition when the presence changes: from, to, reason and failure codes and their English words, the Host and provider, the time and how long the bot stayed in the state it left. An unchanged reading records nothing. History keeps the last 50 transitions of a bot and nothing older than 7 days; the current record is never dropped. In memory: a Relay restart empties it (persistence is deferred).
- P9. Abnormal entries carry their cause: any offline except the Host's grace, a turn running 30 minutes with no change (`stuck_working`), a request for the person shown for 2 minutes after the Controller said nothing is pending (`stale_needs_you`). Each opens one incident `bot_presence_abnormal` on the bot's Host through the incident route, once per cause per bot until a normal reading clears it; further entries of the cause (another failure code, a flapping Host) only count `repeats` on their transitions. A Host that is away cannot be asked: its incident is written when it is back, with how long it was away. Records hold codes, ids and numbers, never conversation.
- P10. The refresh runs after a Host registers, goes away, reports states or changes providers (debounced), and every 10 seconds, which also ends a grace and finds a stuck turn.

## What the owner can do
- P11. `GET /v1/remote/bots/<botId>/presence` answers the record: the current presence with its cause and incident id, the actions that apply now (prepare for dormant, retry for offline with `open_failed`, release for online, only for a connected Controller that takes commands), and the history newest first. `POST .../presence/actions` with `{ action }` answers the record after it. Prepare and retry work for every bot that is not offline for another reason: a session the Relay has not bound yet is first attached as a page's open does, which binds it and starts its runtime, and that open's failure is the answer. Both are owner only; a guest gets 403, an unknown bot 404, an action that does not apply 409, a release of a bot that is working or waiting for the person 409 `presence_busy` with words that say which, a computer not connected 409, a Controller that did not offer commands 501.
- P12. Commands ride once on the warm message (`warm.commands`, unique ids), only to a Controller that asked (`presenceActions=1`, which a Controller sends with `journalWarm=1`); one that did not never sees the field and a Relay that sends it anyway ends the connection. `prepare` and `retry` put the session first in the Host's warm set for 30 minutes and the Controller attaches it at once (retry forgets its failures first); `release` closes the runtime now, even while a page shows or holds the bot (the owner asks from the bot's own page): the Relay first ends the Controller streams of the pages that read the bot through its journal, the page keeps reading its history from the journal, the bot shows Dormant, and the next send (queued while the runtime prepares) or a prepare opens it again. It keeps the session out of the warm set until it is used again: a turn starts, or a page starts showing it after none did (`host-warm-set.md`, W21). A turn running or a request for the person when the command arrives leaves the runtime as it is. The state changes when the Controller reports it.
- P15. The record also carries the bot's moves between Hosts, newest first (`moves`: from and to Host, agent and session, when, who asked), which are kept with its board and survive a Relay restart; the details' Status log lists them ([bot migration](bot-migration.md), M16).
- P13. `list_bots` and `read_bot` give `presence { state, reason?, failure? }` and `status`, never history; `status` also says `dormant` and gives `reason` for offline.

## Errors and refusals
- P14. Not tested: that a Cloudflare Durable Object eviction empties the records (they are rebuilt within one tick of the next reports). Persisting them across restarts is deferred.

| Clause | Test(s) that prove it |
|---|---|
| P1 | protocol `bot-presence.test.ts` > "derivePresence"; `presence-facts.test.ts` > "the Relay reads the shared presence table"; client `bot-presence.test.ts` > "botPresence", "reads exactly what the shared rule reads" |
| P2 | protocol `bot-presence.test.ts` (every vector row) |
| P3 | the vector rows of dormant, reconnecting, uninstalled, provider and failed open; `peer-status.test.ts` > "a bot that can be woken and one that cannot" |
| P4 | `open-failures.test.ts` > "remembers the code of a failed open and forgets it when an open works"; `attachment.test.ts` > "remembering why an open failed"; vector "a resident runtime is never offline for an old failure" |
| P5 | client `bot-presence.test.ts` > "the Resting mark"; `peer-status.test.ts` > "is working, waiting on the person or paused before it is dormant" |
| P6 | `session-state-publisher.test.ts` (resident, open failure, stale request); `remote-host-uplink-client.test.ts` (facts stripped without the acknowledgement); `gateway-session-states.test.ts`; `session-states.test.ts` > "keeps which sessions are resident per Host..." |
| P7 | client `session-states.test.ts` > "tells which sessions are resident from the Host's reports..." |
| P8 | `presence-ledger.test.ts` > "transitions (L1, L2)" |
| P9 | `presence-ledger.test.ts` > "abnormal episodes and their incidents (L3, L4)"; `presence-facts.test.ts` > "what the Relay marks abnormal and why"; `presence-service.test.ts` > "incidents for abnormal episodes"; `observability.test.ts` > "records a bot whose presence the Relay found abnormal..." |
| P10 | `presence-service.test.ts` > "refreshes soon after a change, once for many, and again on every tick" |
| P11 | `presence-service.test.ts` > "the owner's actions", "the routes (owner only)" |
| P12 | `host-warm.test.ts` > "the owner commands for a bot session (H6)"; `warm-keeper.test.ts` > "owner commands (K6)"; `remote-host-uplink-journal.test.ts` > "asks for the owner commands only when it says it takes them..." |
| P15 | `presence-service.test.ts` > "the moves in the status log"; `MoveDialog.test.tsx` > "lists the bot's moves in its status log…" |
| P13 | `bot-peers.test.ts` > "presence in list_bots and read_bot", "presence in list_bots" |
