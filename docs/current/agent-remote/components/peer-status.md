# Peer status
Module: `agent-relay-core/src/peer-status.ts` (the rule), `bot-calls.ts` (`peer`, `list`, `readSession`), `teams.ts` (presence records a pending interaction on the inbox), `agent-controller/src/bot-tools.ts` (`list_bots`, `read_bot`); the instruction line in `agent-remote-protocol/src/bots.ts`.

| Clauses | Gaps when written | Closed by a test | Not tested, with the reason |
|---:|---:|---:|---:|
| 7 | 1 | 5 | 1 |

## Purpose
- S1. A bot reading another bot (`list_bots`, `read_bot`) sees whether it can answer now, so it never waits on one that cannot: `status` is available, working, waiting on the person, paused, offline, uninstalled or not responding; `for` says how long (working, waiting, offline, not responding); `queued_input` counts input not yet picked up. (Tests: `peer-status.test.ts`, `bot-peers.test.ts`, `bot-tools.test.ts`.)

## Guarantees
- S2. One rule decides, first match wins: Host uninstalled, Host reconnecting (it lost its connection a moment ago and is expected back: briefly unavailable, not gone; `for` counts from the drop), Host offline, paused (the person's pause or the bot's unattended pause), a pending approval or question, input unpicked for 5 minutes while no turn runs, a turn running, available. A turn that runs while input waits is working, not unresponsive. (Tests: `peer-status.test.ts`, `bot-peers.test.ts`; the reconnecting state: `host-reconnect.test.ts` > "is briefly unavailable to a bot reading its peer, not offline".)
- S3. `list_bots` and `read_bot` give the same status for the same bot. (Tests: `bot-peers.test.ts`, `bot-tools.test.ts`.)
- S4. The base instructions tell a bot not to wait on a bot that is offline, paused, waiting on the person or not responding, but to tell the person or pick another route. (Tests: `bots.test.ts`.)

## Errors and refusals
- S5. A Host the Relay never saw disconnect (it restarted meanwhile) is offline without a duration; the status of a bot with no inbox yet is available. Not tested beyond the rule's absent `offlineSince`.
- S6. Gap: the page's Chats roster does not show these states; the Relay computes them for a calling bot only.
- S7. A bot whose Host's Controller was uninstalled is `uninstalled`, not `offline`, with `for` counted from the time it was uninstalled: it does not come back by itself, so a bot does not wait on it. (Tests: `peer-status.test.ts`, `bot-peers.test.ts`.)

| Clause | Test(s) that prove it |
|---|---|
| S1 | `peer-status.test.ts`, `bot-peers.test.ts`, `bot-tools.test.ts` |
| S2 | `peer-status.test.ts`, `bot-peers.test.ts` |
| S3 | `bot-peers.test.ts`, `bot-tools.test.ts` |
| S4 | `bots.test.ts` |
| S7 | `peer-status.test.ts` > "an uninstalled Host"; `bot-peers.test.ts` > "reports a bot on an uninstalled Host as uninstalled" |
