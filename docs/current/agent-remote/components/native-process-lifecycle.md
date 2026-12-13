# Native process lifecycle: register, release, budget, reconcile, close
Module: `packages/agent-controller/src/native-processes/` (`registry.ts`, `launch-marker.ts`, `reconcile.ts`, `reconciler.ts`, `end-group.ts`, `process-markers.ts`, `platform.ts`), `session-core/resident-budget.ts` (cap, pressure, release order), `session-core/resident-keeper.ts` (the pass), wired in `host.ts` and `cli.ts`; `team.ts` (one-shot runs); `stdio-directory.ts` and `transcript-divergence.ts` (idle release of every stdio CLI); the Relay's `host-warm.ts` and `pairing-routes.ts` (the owner's cap); the page's `MachineStatusPanel.tsx`, `resident-words.ts` and `WarmSessions.tsx`.

| Clauses | Gaps when written | Closed by a test | Not tested, with the reason |
|---:|---:|---:|---:|
| 17 | 17 | 17 | 0 |

On 2026-12-07 the owner's 16 GB Mac had 31 Claude processes resident (about 4.2 GB): 20 idle tracked runtimes that Claude's idle rule never released, 8 work triages that never ended, and an orphan resume the Controller no longer tracked. Swap reached 1.5 of 2 GB and jetsam killed 3,612 daemons. The owner's rule: no process that is not needed.

## Registration
- L1. Every session CLI a stdio provider spawns carries this run's launch marker, `ORCHARD_NATIVE_LAUNCH=<controller>:<launch>`: `controller` is a hash of the state directory (two Controllers on one machine differ), `launch` names this run (`launch-marker.ts`, M1 to M3). The variable has no `AGENT_HOST_`/`AGENT_REMOTE_` prefix, which the sanitizer strips.
- L2. The registry lists every native process the Controller keeps, `{ pid, kind, purpose, provider, session, startedAt, marker }`, by kind: `session`, `one_shot` (a work triage or a self-review), `server` (the managed OpenCode server and its supervisor, adopted across an update), `helper`. Session entries follow the providers' records of every resident runtime each pass; server entries follow the OpenCode status, read at most once a minute (`registry.ts`, N1 to N4).
- L3. `host status` lists every resident runtime's process, never only the first 64 bindings: the tracked list reads resident runtimes (at most 256), so a released session never pushes a live process out of it, and `end-process` can reach every one of them. Before, dormant bindings filled the 64 slots and the triage processes were invisible.

## Release
- L4. Every provider's runtime is released at idle, Claude Code included: not working, no pending interaction, not a warm member, no page and no holder for the idle grace (10 minutes for a CLI of its own, `IDLE_RELEASE_GRACE_MS`). Divergence stays one more reason (D3, D4 in `transcript-divergence.ts`). A released runtime stays resumable: the next open attaches it again.
- L5. A task's seat is never used again: once the Relay ends the task (a triage's or a review's turn ended, a sub-session stopped), the Host forgets the seat and ends its runtime at once, counted `one_shot`.
- L6. A work triage still running 5 minutes after its session was created, or a self-review after 30, has its turn stopped and its runtime ended, once, and is not attached again (`ONE_SHOT_DEADLINE_MS`).

## The resident budget
- L7. The cap: one runtime per 2 GiB above a 6 GiB base, at least 1 (16 GiB gives 5, 24 GiB gives 9), unless the owner set one for the Host (`host-warm-set.md`, W25). Without memory figures and without the owner's cap there is no budget (B1, K4).
- L8. Pressure: available memory (free, inactive, purgeable) under 15% of RAM, swap used over half the swap in use once it is at least 512 MiB, or the compressor holding over a quarter of RAM (B2). macOS reads `vm_stat` and `sysctl vm.swapusage`; Linux `/proc/meminfo`; Windows gives the installed memory only.
- L9. Every 10 s the keeper releases what exceeds the cap (`budget`) and, under pressure, one more (`pressure`): idle runtimes that are not warm, least recently used first (a shown or held one counts as used now), then idle warm members from the lowest rank, through the warm keeper's `yield`. A runtime with a running turn, a pending interaction or work its CLI still runs between turns (background commands, monitors, subagents: the provider says it is not quiet, `residentBusy`), or one being attached or released, is never chosen, since releasing it ends that work with its process group; a child projection rides with its parent and is not counted (B3, B4).
- L10. Under pressure, or at the cap with no cold runtime left to give way, the budget holds: the warm keeper starts nothing (B5, W24). A page's own open is never refused; the budget gives back other runtimes instead.

## Reconciliation and close
- L11. Every minute, and once at start, the reconciler compares the process table and the markers of the Controller's own children with the registry (`reconcile.ts`, Q1 to Q4): a child of this run that carries its marker, is unregistered and has run 10 minutes is ended (`untracked`). A process that is not the Controller's child is never chosen by its marker, whatever run the marker names: every tool a session starts (a `nohup` gate, a local runner) inherits the CLI's environment. Registry entries whose process is gone are dropped. Each case is counted and logged (`native_process_reconciled`).
- L12. Ending a process is SIGTERM to its process group, then SIGKILL after 3 s (G1, G2); a session CLI leads its own group, so what it started ends with it.
- L13. When the Controller stops or updates, after the providers dispose their sessions, every child of this run that carries its marker is ended by group, registered or not, and counted `restart`; nothing survives as an orphan. A Controller that died without stopping leaves orphans that the next run's first pass ends (L11).
- L13a. The launch ledger (`launch-ledger.ts`, R1 to R3; `native-launches.json` in the Controller's state) records each session CLI this run starts by its pid and the start time the process table gives, after each open or create and on every pass. The first pass at start ends each process an earlier run recorded whose pid runs with exactly that start time, that process alone and never its group, and counts it `orphan`; nothing else of an earlier run is ended. A session open waits for that pass (at most 10 s), so the CLI a killed Controller left writing is ended before the session's writers are read and is never refused as a terminal outside the Controller (`native_session_owned`). Smoke M2 found it twice: a page reattached 2 s after a killed Controller came back and was refused; on Linux (item 95) the killed run's CLI was adopted by `systemd --user`, which the earlier parentless-and-marker rule missed, and a marker rule would also have ended tools the session started on purpose.
- L14. The managed OpenCode server is kept across an update on purpose, so its work survives: the new Controller adopts it and lists it as `server` with its supervisor. It carries no launch marker, so reconciliation never ends it; `opencode server stop` does.

## Visibility
- L15. The computer page's live panel says "Resident N/M" / "常驻 N/M 个" (no M while there is no budget), the processes by kind, "memory is tight, releasing" / "内存吃紧，正在释放" under pressure, and the releases since start by reason: idle, over the cap, memory pressure, one-shot done, untracked, restart. `MachineStatus.resident` carries the same, and the first 64 processes (pid, kind, purpose, provider, age; no command line, path or environment).
- L16. The release counts are kept in the Controller's memory since it started; a restart begins them again.

| Clause | Test(s) that prove it |
|---|---|
| L1 | `native-processes.test.ts` > "the launch marker (M1 to M3)" |
| L2 | `native-processes.test.ts` > "the registry (N1 to N4)" (both) |
| L3 | `tracked-processes.test.ts`; the host reads resident bindings (`host.ts` `residentBindings`) |
| L4 | `transcript-divergence.test.ts` > "idle release of a forking CLI (D4)"; `stdio-directory-divergence.test.ts`; `idle-sessions.test.ts` > "releases an unheld session after 10 minutes by default"; `residency.test.ts` |
| L5 | `task-worker.test.ts` > "ends its runtime as soon as its answer is in, so no process stays behind", "stops an ended sub-session's running turn and lets its runtime go"; process `native-lifecycle.process.test.ts` > "leaves no process of a one-shot run once its answer is in" |
| L6 | `task-worker.test.ts` > "stops a triage that runs past its deadline and ends its runtime" |
| L7 | `resident-budget.test.ts` > "the resident cap (B1)"; `resident-keeper.test.ts` > "takes the cap the owner configured for the Host", "has no budget without memory figures..." |
| L8 | `resident-budget.test.ts` > "memory pressure (B2)", "reading memory figures" |
| L9 | `resident-budget.test.ts` > "which runtimes give way (B3)" (with "counts an idle runtime whose CLI still runs work between turns as busy…"); claude `session.test.ts` > "is not quiet between turns while background tasks run…"; "a pass of the budget (B4, B5)"; `resident-keeper.test.ts` > "releases idle runtimes past the cap..."; process `native-lifecycle.process.test.ts` > "gives back idle runtimes down to the cap, least recently used first, and keeps a working one" |
| L10 | `resident-budget.test.ts` > "holds new warm starts at the cap only when no cold runtime is left..."; `warm-keeper.test.ts` > "starts nothing while the budget holds..." |
| L11 | `native-processes.test.ts` > "reconciliation (Q1 to Q4)", "the reconciler (P1, P2)"; process `native-lifecycle.process.test.ts` > "ends an untracked child that carries this run's launch marker..." |
| L12 | `native-processes.test.ts` > "ending a process group (G1, G2)" |
| L13 | `native-processes.test.ts` > "leaves no child of this run when the Controller stops..."; process `native-lifecycle.process.test.ts` (the stop at its end) |
| L13a | `native-processes.test.ts` > "says when the first pass, which ends what an earlier run left writing, is over (P4)", "the launch ledger (R1 to R3)", "the reconciler and its ledger (P3, P5)"; `host-earlier-run.test.ts`; process `native-launch-ledger.process.test.ts` |
| L14 | `native-processes.test.ts` > "the registry" (servers left to their own registration); the OpenCode server carries no marker (`opencode-server.ts` spawns with the sanitized environment) |
| L15 | `MachineStatusPanel.test.tsx` > "the native processes the Controller keeps" (all three); protocol `MachineResident` |
| L16 | `native-processes.test.ts` > "counts releases by reason" |

Chosen defaults and why:
- Idle grace 10 minutes: the owner's figure. A page that shows a session keeps it; the budget handles pages left open.
- Cap `floor((RAM - 6 GiB) / 2 GiB)`: about 1 runtime per 2 GB above a base the system, browsers and the owner's own tools use; the owner's example gives 5 on 16 GB and 9 on 24 GB.
- Swap at 50% only from 512 MiB: macOS grows swap files as needed, so a small file mostly used is not yet pressure; the 12-07 storm had 1.5 of 2 GB.
- Compressor over 25% of RAM: macOS compresses before it swaps, so a large compressor is the earlier signal.
- One extra release per 10 s pass under pressure: memory is given back promptly but a recovering Host is not emptied at once.
- Untracked grace 10 minutes: a session being created is bound within seconds, so an unregistered child older than the idle grace serves no one.
- Triage deadline 5 minutes, review 30: a triage reads one board and calls one tool; a review reads one conversation.
