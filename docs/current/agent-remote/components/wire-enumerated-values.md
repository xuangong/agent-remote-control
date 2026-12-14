# Enumerated values on the wire
Module: `packages/agent-remote-protocol/src/tolerant-read.ts` (`withFallback`, `readTolerant`), `codec.ts`, `remote-host-uplink.ts` and `uplink.ts` (the readers), every schema file that declares a closed set; tests: protocol `enumerated-values.test.ts` with `testing/wire-enums.ts`, the codec tests of each set, agent-client `session-channel-transport.test.ts`, relay-core `gateway-session-states.test.ts`, agent-session-runtime `remote-host-uplink-client.test.ts`.

| Clauses | Gaps when written | Closed by a test | Not tested, with the reason |
|---:|---:|---:|---:|
| 7 | 7 | 7 | 0 |

A page, the Relay and a Controller are released apart, so each reads frames from senders newer than itself. A value a newer sender adds to a closed set must never cost a reader its frame or its connection (protocol.md, "Enumerated values").

## Clauses
- W1. Every closed set of strings (a union of two or more string literals) in a frame a page, the Relay or a Controller reads declares a fallback, one of its own values, with `withFallback`; a set without one fails the contract test, so a set added later cannot skip it. A fallback that is not a value of its set throws when the schema loads.
- W2. Every reader of a wire frame (`codec.ts` decoders, `decodeRemoteHostUplinkMessage`, `decodeUplinkMessage`) accepts any non-empty string in such a set, of any length, and reads a value the set does not name as its fallback; a value it names stays as it is. An empty string or a value that is not a string is still refused.
- W3. Only the value is replaced. An object stays closed at the Relay and a Controller (a page alone reads past fields it does not name); a union reads through the variant that replaces fewest values; two unknown values of a set of distinct values read as one; rules tying fields together apply to what was read.
- W4. A fallback is the value that does least on the reader's side: an intent reads as its most cautious choice (a plan action `reject`, a tool decision `deny`, a delivery `next_turn` or `queue`, a pairing purpose `host-only`, a request method `GET`), a status as its neutral or unknown value, a kind as its general value. The plan approval set holds `reject`, so an unknown plan action never reads as an approval.
- W5. No connection closes or reopens over an unknown value: a page's session channel, the Relay's link to a Controller and a Controller's uplink keep their socket and registration and pass the fallback on.
- W6. Senders stay strict: every encoder refuses a value its set does not name, and the Relay's check of the records it keeps (`decodeSessionChannelServerMessageStrictly`) refuses it too.
- W7. A committed succession's receipt is evidence checked by meaning: its phase must read `committed` and it holds no `resumePhase`, so another value there refuses the frame for what it says, not for its set; its other sets read as every set does.

| Clause | Test(s) that prove it |
|---|---|
| W1 | protocol `enumerated-values.test.ts` > "reads every closed set of <frame> with its fallback, keeping the frame" (six readers; fails with "no fallback" when a set's declaration is removed), "takes the fallback from the set itself, and refuses a fallback the set does not hold" |
| W2 | protocol `enumerated-values.test.ts` > "reads every closed set of <frame> ..." (each known value stays; an unknown value of 26 and of 1,000 characters reads as the fallback), "reads a session state a later Relay adds as idle, and keeps the frame" (empty and non-string refused); the per-set tests in `codec.test.ts`, `host-environment.test.ts`, `item-keys.test.ts`, `message-delivery.test.ts`, `remote-host-heartbeat.test.ts`, `remote-host-journal.test.ts` > "journal reasons a later sender adds", `remote-host-security.test.ts`, `session-control.test.ts`, `session-outbox.test.ts`, `session-states.test.ts`, `uplink.test.ts` |
| W3 | protocol `enumerated-values.test.ts` > "reads every closed set of <frame> ..." (the read frame equals the sample with only the marked value replaced, through nested unions), `uplink.test.ts` and `remote-host-uplink-client.test.ts` (a read method on a read path) |
| W4 | protocol `message-delivery.test.ts`, `remote-host-heartbeat.test.ts` > "reads a pairing purpose a later Relay adds as host-only ...", `enumerated-values.test.ts` (the declared fallback of each set, plan approval included); `codec.test.ts` > "preserves plan revision feedback only on a rejection" |
| W5 | agent-client `session-channel-transport.test.ts` > "a value a later Relay adds to a closed set"; relay-core `gateway-session-states.test.ts` > "reads a state a later Controller adds as idle, short or long, and keeps the Controller connected"; agent-session-runtime `remote-host-uplink-client.test.ts` > "reads a value a later Relay adds to a closed set as its fallback, short or long, without disconnecting the Host" (each fails when the reader refuses unknown values) |
| W6 | the per-set tests named in W2 (each asserts the encoder refuses the unknown value), `enumerated-values.test.ts` > "reads a session state a later Relay adds as idle" (the strict reader refuses it) |
| W7 | protocol `enumerated-values.test.ts` (`CHECKED_BY_MEANING`; the participants' `kind` of a committed replay reads as every set does), `session-succession-replay.test.ts` |
