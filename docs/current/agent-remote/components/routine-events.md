# Event routines: sources, signatures and quiet runs
Module: `agent-relay-core/src/routine-events.ts` (`sealSigning`, `openSigning`, `verifyGithub`, `verifySigned`, `githubEvent`, `eventMatches`, `branchMatches`; pure), `routines.ts` (`receive`, `setRoutine`, `rotateHook`, `wake`), `gateway.ts` (`handleHook`: headers, body limits, answers), `tasks.ts` and `teams.ts` (the `quiet` run); `agent-remote-protocol/src/routine-schedule.ts` (the event schedule's `source`, `signed`, `on`, `branches`, `workflows`, `conclusions`), `routines.ts` (`hook.signing`, `HOOK_GITHUB_BODY_LIMIT`, `HOOK_SIGNATURE_WINDOW_MS`), `task.ts` (`TeamTask.quiet`, `eventWakeText`), `team.ts` (`wake_main.text`); the Host: `agent-controller/src/team.ts` (a quiet run's one tool); the page: `agent-remote-lab/src/conversation/assistant/RoutinesList.tsx`. Design: `docs/superpowers/specs/2026-12-08-coordination-gaps-design.md` section 6.

| Clauses | Gaps when written | Closed by a test | Not tested, with the reason |
|---:|---:|---:|---:|
| 8 | 0 | 8 | 0 |

- E1. An event routine is started by one of three sources:
  - any call to its address (`webhook`, as before);
  - a signed call (`signed`);
  - GitHub (`source: github`).

  Only the person makes one. (Tests: protocol `event-sources.test.ts`; relay-core `routines.test.ts`.)
- E2. A signed or GitHub routine has a signing secret. It is shown once, with the address, when the routine is made or its address replaced. It is kept only sealed with AES-256-GCM, under a key derived from the address's own secret. The Relay keeps that secret only as a hash, so it can open the signing secret only on a call to that address. A routine that becomes signed gets a new address. (Tests: relay-core `routine-events.test.ts` > "the signing secret"; `routine-sources.test.ts` > "shows its signing secret once…", "gets a new address…".)
- E3. A GitHub delivery must carry `X-Hub-Signature-256`, the HMAC-SHA256 of the body with the signing secret. A signed call must carry `X-Arc-Signature`, the HMAC of `<X-Arc-Timestamp>.<body>`, with a timestamp within five minutes. Anything else is answered 401 and keeps nothing. (Tests: `routine-events.test.ts` > "signatures"; `routine-sources.test.ts`.)
- E4. A GitHub delivery may be up to 256 KB. It is reduced before anything is kept:
  - a push to a branch keeps repository, branch, before, after and pusher;
  - a finished `workflow_run` keeps repository, workflow, branch, sha, conclusion and URL.

  A ping is answered and starts nothing. A tag push, an unfinished run or any other event starts nothing. Any other sender's body stays limited to 8 KB. (Tests: `routine-events.test.ts` > "a GitHub delivery"; `routine-sources.test.ts` > "answers a ping…", "refuses a body over 8 KB…".)
- E5. Filters decide without a model and record nothing when they do not match:
  - `on`: the events watched, both by default;
  - `branches`: names or globs, where `*` matches within a segment and `**` across segments;
  - `workflows`;
  - `conclusions`: failure, cancelled and timed_out by default.

  (Tests: `routine-events.test.ts` > "the filters"; `routine-sources.test.ts`.)
- E6. Runs keep today's rules: at least five minutes apart, with events in the gap batched, at most 20.
  - An event run is a sub-session of its own, marked `quiet`. It starts with the event fenced as data and the routine's prompt, and nothing else.
  - Its one tool is `wake_main(reason, text?)`, and its final text reaches no one.
  - When it ends without waking anyone, it ends, and no result, notice or turn reaches the bot.

  (Tests: `routine-sources.test.ts` > "ends quietly…".)
- E7. `wake_main` from an event run queues one urgent line, `[Routine "<name>" · event run N · woke]`, carrying the reason and the finding (at most 1,000 characters), quoted. A second call changes nothing, and the run's outcome is `woke`. (Tests: `routine-sources.test.ts` > "wakes the bot once…"; protocol `event-sources.test.ts`.)
- E8. The routine form offers the source, and for GitHub the events, branches and workflows. It shows the signing secret once beside the address, with how GitHub or a signed sender uses it. All of this is in English and Chinese. (Tests: `RoutinesList.test.tsx` > "an event routine's source…".)

Not built: detecting a push by polling `git ls-remote` from the Controller. A push is detected through GitHub's push webhook, which is the other path the design names. Polling would serve a repository whose host sends no webhooks.

E2E: `packages/agent-e2e/flows/e40-event-sources.e2e.ts` (E40).
