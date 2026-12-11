# Controller uplink patience and drop diagnosis
Module: `packages/agent-session-runtime/src/transport/uplink-patience.ts` (the allowances), `remote-host-uplink-client.ts` (where they apply), `packages/agent-controller/src/uplink-drops.ts` (what is recorded at a drop), `host.ts` and `cli.ts` (the wiring and the log line), `observability/observability.ts` (`captureHostFlapping`); tests: `uplink-patience.test.ts`, `uplink-drops.test.ts`, `host-uplink-drops.test.ts`, `cli.test.ts`, `observability.test.ts`.

| Clauses | Gaps when written | Closed by a test | Not tested, with the reason |
|---:|---:|---:|---:|
| 8 | 8 | 8 | 0 |

A loaded machine answers late, not never. Ending a slow connection only makes the Host flap, so the Controller waits longer before it calls a connection dead, keeps its real failure detection bounded, and records what the machine was doing when a connection did drop.

## Allowances
- U1. The handshake and registration of a connection may take `registrationTimeoutMs` (default 15 000 ms). Each connection in a row that ended before it registered doubles the next allowance, to at most four times the base and never over 60 000 ms (15, 30, 60, 60 ...); a registration resets it. A connection that registered and later dropped does not lengthen it. Reconnect backoff with jitter (1 s base, 30 s cap) is unchanged, except that the first try after a registered connection ended goes at once, within a quarter of the base (0 to 250 ms): a Relay reset closes every Controller at once and they come back spread over that quarter (relay-host-session C39).
- U2. The Relay may stay silent for two heartbeat intervals and one acknowledgement timeout (`2 * intervalMs + timeoutMs`, 75 s at the Relay's 30 s and 15 s): one missed heartbeat is tolerated. A heartbeat restarts the count. A Relay that went silent is dropped (`heartbeat_timeout`) within that bound; the Relay drops a silent Controller within the same bound (relay-host-session C8).
- U3. When the silence timer itself fires more than 2 s late, this process was stalled (its event loop did not run) and the Relay's heartbeat is still unread; the connection gets one more acknowledgement timeout, once per silence, before it is dropped.

## Drop diagnosis
- U4. A `disconnected` diagnostic carries `connectionMs`, how long the connection had been registered, or for one that never registered `registrationTimeoutMs`, its allowance. The uplink log line `uplink_disconnected` adds `eventLoopLagMs` (the longest event-loop stall of this process since the previous drop, from `perf_hooks.monitorEventLoopDelay` at 20 ms resolution), `loadAverage`, `freeMemoryRatio` and `connectionMs`; it holds no key, URL or payload.
- U5. The measurements never throw into the uplink: a meter that fails leaves its field out.
- U6. Five drops within ten minutes (`FLAPPING_DROPS`, `FLAPPING_WINDOW_MS`) record one `host_flapping` incident through the incident store (`code: host_flapping`) with `flapping: { windowMs, drops, byReason, eventLoopLagMs?, previousConnectionMs? }`, the recent drops (`uplinkDisconnects`) and the machine's load. Further drops of the same storm record again only after a full window; a failing store never fails the drop.
- U7. The incident, its trigger and `flapping` are in the public schema (`session-incident.ts`, frozen in `fixtures/session-incident.v1.json` as `hostFlappingIncident`); the page words the trigger "The connection to the Relay kept dropping" (zh 与 Relay 的连接反复断开).
- U8. The Controller's health snapshot keeps counting drops for its `uplink_unstable` warning (six in an hour), unchanged.

| Clause | Test(s) that prove it |
|---|---|
| U1 | `uplink-patience.test.ts` > "the registration allowance" (both tests), "reconnecting while the Relay stays down" (both tests: the first retry at once, then 1 s doubled to 30 s with equal jitter); `remote-host-uplink-diagnostic.test.ts` > "records why reconnection stops when credential persistence fails after the socket closes" |
| U2 | `uplink-patience.test.ts` > "tolerates one missed heartbeat: the deadline is two intervals and a timeout", "is restarted by each heartbeat, so a healthy Relay is never dropped"; `remote-host-uplink-diagnostic.test.ts` > "retains heartbeat timeout as the first cause and records recovery without logging healthy heartbeats" |
| U3 | `uplink-patience.test.ts` > "gives one more acknowledgement timeout when the deadline timer came late because this process was stalled, and then ends it", "forgives a stall once per silence, and a heartbeat that arrives in the extra time keeps the connection" |
| U4 | `uplink-patience.test.ts` > "what a drop reports"; `cli.test.ts` > "adds to a dropped connection's line the stall of the event loop, the load, the free memory and how long it had lasted"; `host-uplink-drops.test.ts` > "logs each drop with the machine facts..." |
| U5 | `uplink-drops.test.ts` > "leaves out what it could not measure and never throws into the uplink", "measures this process's own event loop with the real meter..." |
| U6 | `uplink-drops.test.ts` > "repeated drops" (all four); `host-uplink-drops.test.ts` > "logs each drop with the machine facts, and leaves a host_flapping incident at the fifth within ten minutes"; `observability.test.ts` > "captures repeated uplink drops as one host_flapping record..." |
| U7 | protocol `session-incident.test.ts` > "accepts the frozen fixture for each record", "refuses a flapping record that carries more than counts, a window and two timings" |
| U8 | `controller-health.test.ts` (unchanged) |
