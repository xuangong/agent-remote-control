# Session observability (session-stability programme, step 1)

Status: approved by the owner 2026-12-03; built on `feat/session-observability`.

## Why

A 31-hour Controller log of one Mac showed 257 `session_attach` requests, 188 successful (73%). The failures were 37 `native_unresponsive`, 18 `session_attach_failed` (too generic to act on) and 12 `session_extensions_mismatch`, and about 125 attaches started and never completed. Each case took hours of log reading to place. This step makes every open and send observable, and writes an incident record by itself when one fails or hangs. It spends no model tokens: no canary, no probe. Numbers come from real use; checks run on the scripted provider.

## Boundaries

- Provider SDK: two optional additions only, `observeWait` (a no-op unless the Controller installs an observer) and `AgentSessionRuntime facts` (`incidentFacts`, optional). No provider name is checked anywhere.
- Protocol: additive. New file `model/session-incident.ts` (record, summary, stats, leg, guards), new codes and en/zh words in `model/session-errors.ts`. The compatibility digest is not touched.
- Controller: a new module `agent-controller/src/observability/` owns stages, waits, watchdog, incidents and stats. `session-core` calls it; it reads session facts through ports.
- Relay: keeps its own leg of each request and one read route; it adds nothing to Relay session state.
- Client: carries the id and renders the report action; it never interprets native runtime text.

## Clauses

### Request identity
- O1. One request id covers an open, a send and a takeover on all three tiers. It matches `^[a-zA-Z0-9-]{1,80}$` (the pattern the Controller already accepts).
- O2. The page makes the id: HTTP calls that lead to an attach, child attach, create or takeover carry it in the `X-Arc-Request-Id` header; a send already carries `payload.requestId` through the Relay unchanged, and the client's default ids are unique per client (`remote-web-<random>-<n>`).
- O3. The Relay adopts a valid page id as the `requestId` of the `rpc_request` it sends to the Host, and mints one when there is none or it is already pending. The Controller's `host_request_started` and `host_request_completed` carry that id, as do the Relay's diagnostic events and every error answer (the page already reads `requestId` from an error body).
- O4. A send is observed under its `operationId` (a UUID the page, the Relay and the Controller all carry in the message): the Controller opens a request scope around the `send_message` operation.

### Stages
- O5. `createStages(clock)` returns `run(name, fn)`, which records the start, the end, the duration and the outcome (`ok`, `failed`, `timeout`) of one stage and rethrows what `fn` threw. A failure is remembered against the stage (`failedStage(error)`), so the answer's code can be chosen by place and not by text.
- O6. The stages of an open are `release_wait` (a release in progress, and the idle wait), `owner` (a takeover), `open` (the whole directory open, which holds the next two for a managed stdio runtime), `close` (closing an old runtime), `start` (starting the native process and resuming the session, one call into the provider; a start and a resume cannot be told apart without the provider), `register` (registering with the Relay) and `ready` (the Controller's own bookkeeping). A send has no stages of its own.
- O7. Each request emits one `session_open_completed` (or `session_send_completed`) event: `requestId`, `operation`, `outcome` (`ok` or `failed`), `code` (precise), `totalMs`, `stages` (name, durationMs, outcome) and the session digest. It is written to the Controller log through the existing request diagnostic sink and counted in the stats. It never carries content.

### Precise codes
- O8. Where the generic `session_attach_failed` was answered, the code is chosen by the stage that failed: `release_timeout` (`release_wait`), `close_timeout` (`close`), `native_owner_busy` (`owner`, a handoff in progress), `process_spawn_failed` (`start` or `open`, a Node spawn error: the process never ran), `resume_rejected` (`start` or `open`, the CLI refused or failed the resume), `relay_register_failed` (`register`). Existing typed codes (`native_unresponsive`, `native_session_owned`, `session_in_use`, ...) are kept as they are. `session_attach_failed` remains only for a failure with no stage.
- O9. `session-errors` keeps en and zh words for each code (`sessionErrorWords(code)`); `sessionAttachFailure` returns the English `error` as before and the the words in both languages are `sessionErrorWords(code)`. An older reader that does not know a new code shows the generic words.

### Pending waits
- O10. Every await that can wait long registers `observeWait(label, ref, promise)`: a short label, the session ref and the start time, and unregisters when it settles. Covered: `release`, `idle_wait`, `dispose` (and `dispose_part`), `process_exit`, `takeover_call`, `relay_request`, `resume`, `relay_register`, `owner_stop`.
- O11. Every new wait has a deadline. A wait registered with a `deadlineMs` that passes is reported as overdue; none is cancelled by the registry.
- O12. The watchdog scans the open requests every second (injected scheduler). A request open past its deadline (open 20 s, takeover 45 s, send 30 s) is a hang: one incident naming the waits still pending, once per request. The request is not touched: the existing fallback (resume deadline, release deadline, rollback, force-end) still ends it.

### Incident capture
- O13. A capture starts on a failed open or send, a hang, an unexpected native process exit, or a manual report from the page. Capture runs after the code is chosen and never before the answer or the fallback: it is started without being awaited, each source of facts has its own 2 s bound, and any failure of capture is swallowed.
- O14. A record is JSON at `<state dir>/incidents/<id>.json` with: version, id, trigger, capturedAt, requestId, operation, code, session digest and provider id, stages with durations, a short timeline, pending waits, the session's ownership record (kind and generation digest), handoff state, release and backoff flags, pending interaction ids, the native process (alive, pid, age, exit code or signal, children), other local processes holding the session, the recent uplink disconnects with reasons, the extension parts diff by name, Controller version, provider path and version, machine load and memory pressure, and `repeats`.
- O15. Redaction by construction: a record is built only from the fields above, each copied by name; strings are capped at 200 characters, arrays at 20 items; no prompt, message, tool input or output, credential or environment value is ever read. The reader refuses a record with an unknown key. A record is at most 32 KB; over that, the timeline and then lists are cut.
- O16. The store keeps at most 50 records and none older than 7 days (pruned on write and at start). The same session digest and code inside 10 minutes writes no new record: the first record's `repeats` and `lastRepeatAt` are updated. A manual report is never deduplicated.
- O17. The stats keep one line per finished open or send (`opens.jsonl`, at most 2000 lines and 24 hours kept), which feeds `incidents stats`.

### Access
- O18. Host routes (owner only through the Relay): `GET /remote/incidents` (summaries, newest first), `GET /remote/incidents/<id>`, `GET /remote/incidents/stats`, `POST /remote/incidents` (a manual report: `requestId`, optional `sessionRef`). The Relay forwards them as `GET|POST /v1/remote/hosts/<id>/incidents[/<id>|/stats]` and refuses a recipient.
- O19. The Relay keeps its leg of a request, `{requestId, hostId, path kind, sentAt, events, outcome}`, for the last 200 requests per Host or 24 hours, in memory, and returns it at `GET /v1/remote/hosts/<id>/request-legs/<requestId>` for the owner. It records `rpc_sent`, `rpc_answered` (status, code), `rpc_timeout`, `rpc_failed` and `host_disconnected` for the request.
- O20. The command line: `agent-remote-controller host incidents [list]`, `host incidents read <id>`, `host incidents stats`, all read-only; `read` also fetches the Relay leg by the record's request id and prints both under `controller` and `relay`. They work against a remote Host through the Relay (`--host`).
- O21. The computer page, Maintenance tab: a "Recent problems" list (time, bot or session, code in words, the stage where it stopped); opening one shows the record readably. The Overview tab shows one line: the last 24 h open success rate, p95 open time, hangs, and the top failure codes. An error shown in a conversation has a "Report this problem" action that sends the current request id as a manual report.
- O22. The success rate, p95 and hangs are computed from the recorded opens only; with none recorded the page says there are none, not 100%.

## Tests

Unit (fake timers and clocks): stages and the summary event; each precise code; the wait registry and the watchdog (a hung await yields an incident naming it); capture content and redaction; dedup and retention; the command line. Contract: protocol fixtures for the record, the summary, the stats and the leg, consumed by the Controller, the Relay and the page. Transport: a real-transport test that one request id goes page to Relay to Controller and `incidents read` merges both legs. Component: "Recent problems" and the report action, Chromium and WebKit, en and zh. Local: `pnpm local up`, SIGSTOP on a provider process this check started, an incident that names the pending wait, read from the command line and the page.

## Deferred

Listed in the final report of the step.

## As built, where it differs from the plan
- Ownership and handoff facts, the native process, its children and the other writers come from the directory (`incidentFacts`), which a managed stdio directory implements through its adapter's optional `incidentFacts` (Claude Code). Other directories give none, so their records omit those sections.
- Machine memory pressure is the free-memory ratio and the Controller's resident size; macOS `memory_pressure` is not run.
- `AGENT_HOST_OPEN_HANG_MS` shortens the open hang deadline of a Controller (default 20 s); `pnpm local up` passes it to the development Controller so a local check does not wait out the real deadline.
- The stage of an incident is shown in the row's meta line, not as a badge, because the kit's badge truncates in an item's action area.
