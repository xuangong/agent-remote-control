# Host scheduling data for bots
Module: `packages/agent-controller/src/host-summary.ts` (the 30 s ring and the trend), `host-status.ts` (`sample`), `host-processes.ts` (`sessionFigures`), `uplink-drops.ts` (24 h drop history); `packages/agent-relay-core/src/host-place-summary.ts`, `host-places.ts`, `host-choice.ts`, `bot-calls.ts` (`readHost`); `packages/agent-remote-protocol/src/host-summary.ts` (the shape), `bots.ts` (instructions, `HOST_PROGRAMS_RULE`); `packages/agent-controller/src/bot-tools.ts` (tool descriptions).

| Clauses | Gaps when written | Closed by a test | Not tested, with the reason |
|---:|---:|---:|---:|
| 15 | 15 | 15 | 0 |

A bot that places work needs more than a load label: how busy a Host has been, which way it is moving, what the Controller's own sessions cost and whether its connection is stable. It never needs the names of other programs, and it never gets them: for details about a Host it asks a bot running there.

## The Controller's summary
- H1. A Controller started with `summarySampling` samples at once and then every 30 s (`HOST_SUMMARY_SAMPLE_MS`), with no page watching. A sample still running makes the next tick a no-op; a failed sample leaves a gap. The installed Controller sets it; tests leave it off.
- H2. The ring keeps 15 minutes (`HOST_SUMMARY_WINDOW_MS`). A sample holds machine CPU share, memory used and total, swap (Linux from the same `meminfo` read, macOS from one `sysctl -n vm.swapusage`, absent on Windows) and load average (absent on Windows). It reuses the live status reader's CPU meter, `vm_stat` and process read; the background CPU meter is its own, so a page's 2 s reads do not shorten its 30 s window.
- H3. The trend (min, average, max of CPU share and memory used share) appears from six samples (`HOST_SUMMARY_MIN_SAMPLES`). Direction compares the later half with the earlier half: CPU moving by 0.10 or memory by 0.05 is a move; a rise in either is `rising`, otherwise a fall in either is `falling`, otherwise `steady`.
- H4. Controller sessions: the CPU (cores' worth) and resident memory of each session's process tree, from the pids the providers recorded and one process table read. Only those trees are read; no other row is named, kept or returned. The latest sample lists at most 16 sessions (largest memory first) with title and provider; the count and totals cover all of them. Titles are re-read every five minutes, not each sample; on Windows the process table is read at most every two minutes.
- H5. Stability: the Controller keeps each uplink drop for 24 hours (at most 500) with a one-word reason label (`heartbeat_timeout`; a message is cut to its first word, anything else is `other`). The summary counts drops in the last hour and the last 24 hours by reason, and the time of the last drop. Counts restart with the Controller.
- H6. The status route returns the summary only for `GET /remote/host-status?summary=1`; the page's read is unchanged and a non-owner gets session counts only. The wire allows that one query and nothing else on the path. A Controller advertises `hostSummary=1` at connection; the Relay sends the query only to a Controller that did, since an older one would drop the connection on it.

## What bots read
- H7. `list_hosts` gives each online Host `now` (CPU, memory, swap, load average), `trend15m` (min, avg, max for CPU and memory, minutes covered, direction), `controllerSessions` (count, CPU, memory) and `stability` (drops in the last hour and 24 hours by reason, last drop time). `reconnecting` Hosts show `stability.reconnecting`. A Host without a summary is listed as before. The addition is about 570 bytes per Host, whatever the number of sessions.
- H8. `read_host` adds the same figures and lists each Controller session (at most 16) with title, who keeps it (a bot's name, `work session of <bot>`, or `session of the person`), provider, CPU and memory; the caller's own sub-sessions carry the id `stop_sub_session` takes. About 155 bytes per session.
- H9. No other program's name, command line or user name reaches any bot-visible payload: the Relay builds each field by name from a schema-checked summary, a summary with any extra field is refused whole, and the process list, environment tools and user names of a status never leave the Relay.

## Choosing
- H10. `host: "auto"` ranks by load tier first, then puts a Host with three or more drops in the last hour (`FLAPPING_DROPS`) after the others, then a Host whose trend is `rising` after a steady or falling one, then by free memory, idle CPU and fewest sessions. An overloaded Host is never chosen.
- H11. A flapping Host is chosen only when nothing else fits, and the reason says so. The reason names the system, the average CPU over the minutes covered, the direction, free memory, running sessions and the drops (`chose office-windows: Windows 11, CPU avg 12% over 15 min, steady, 62% memory free, 1 session, no drops in 24 h`).

## Instructions and tools
- H12. The standing instructions (v21) say, next to the Host choice, that a Host's resources, trend, Controller sessions and drops are in `list_hosts` and `read_host`, that other programs never are and a bot asks a bot running there, to check the trend before long work, to add none to an overloaded or flapping Host and to stop or move its own sessions when they fill one. The length budget moved from 5250 to 5500 characters for this.
- H13. `list_hosts` and `read_host` descriptions state the same rule (`HOST_PROGRAMS_RULE`) and name the new fields.

## Seams
- H14. The Relay asks only what the Controller says it serves (`hostSummary`), and a Controller of this version answers a Relay's `?summary=1` over the real uplink.
- H15. A bot's `list_hosts` against a real Relay and Controller shows the trend, the Controller session with its memory and the stability, and `read_host` names the session; a real unrelated process on the machine appears nowhere.

| Clause | Test(s) that prove it |
|---|---|
| H1 | `host-summary.test.ts` > "samples at once, then every 30 seconds, without any page watching", "never overlaps samples...", "skips a failed sample and carries on" |
| H2 | `host-summary.test.ts` > "keeps 15 minutes of samples, the oldest dropping out"; `host-status.test.ts` > "the background sample" (all four) |
| H3 | `host-summary.test.ts` > "gives no trend before six samples...", "trend math and direction" (all four) |
| H4 | `host-processes.test.ts` > "session figures"; `host-summary.test.ts` > "the Controller sessions" (both) |
| H5 | `uplink-drops.test.ts` > "the 24 hour drop history" (all three); `host-summary.test.ts` > "stability counts" (both) |
| H6 | `control-routes.test.ts` > "adds the background summary to the host status only when the read asks for it"; protocol `uplink.test.ts` > "accepts the host status read, with or without the summary, and nothing else after it"; `remote-host-uplink-client.test.ts` > "advertises the host summary only when the Controller keeps one..." |
| H7 | `host-scheduling-data.test.ts` > "list_hosts with scheduling data" (all four) |
| H8 | `host-scheduling-data.test.ts` > "read_host session lines"; `bot-calls.test.ts` > "lists the Controller sessions of a Host by their keepers..." |
| H9 | `host-scheduling-data.test.ts` > "what no bot ever sees of other programs" (all five); `bot-calls.test.ts` > "lists the Controller sessions of a Host by their keepers..." (serialized output, with programs in the status) |
| H10 | `host-choice.test.ts` > "choosing by trend and stability" > "prefers a steady or falling Host...", "avoids a Host with three or more drops...", "ranks a flapping Host after a rising one...", "still refuses when every Host is overloaded..." |
| H11 | `host-choice.test.ts` > "choosing by trend and stability" > "explains the choice with its trend and its drops", "says how many drops a Host had when it had some", "avoids a Host with three or more drops..." |
| H12 | protocol `bots.test.ts` > "states the Host resource rule next to the Host choice...", "teaches the coordinating habits of version 21 in a short text" |
| H13 | `task-worker.test.ts` > the Host tools test (`HOST_PROGRAMS_RULE` in both descriptions) |
| H14 | `host-scheduling-data.test.ts` > "which Controllers are asked for the summary"; `remote-host-uplink-client.test.ts` > "advertises the host summary only when the Controller keeps one..." |
| H15 | `agent-e2e/flows/e32-host-scheduling-data.e2e.ts` |
