# Test routing: browser runs on the Mac
Module: test support. The Playwright configs (`agent-remote-lab/playwright.components.config.ts`, `agent-remote-lab/e2e/session-live-cache.playwright.config.ts`, `agent-e2e/playwright.native.config.ts`, `agent-remote-debugger/playwright.config.ts`), `scripts/run-tests.mjs`, `scripts/release-gate.mjs` and `scripts/lib/display-awake.mjs`. Real Apple WebKit runs on the Mac; builds, verify and Chromium run on the Linux tester.

| Clauses | Gaps when written | Closed by a test | Not tested, with the reason |
|---:|---:|---:|---:|
| 4 | 0 | 1 | 2 |

## Why
On 2026-12-10 the owner found the cause of the Mac swap storms and of the WebKit page loads that needed retries (7 to 19 per gate): Playwright WebKit trace screenshots taken while the display sleeps leak IOSurface memory held by the kernel, so no process shows it in `top`. It is a macOS issue; Playwright's maintainers reproduced it on 1.63 and 1.64, and upgrading does not help. Both storms hit while the display was off. `trace: 'retain-on-failure'` records a screenshot for every action of every test and deletes it only when the test passes, so every WebKit run leaked.

## Clauses
- T1. Traces keep DOM snapshots and take no screenshots, in every Playwright config and every browser: `trace: { mode: 'retain-on-failure', screenshots: false }`. A failure still has a trace whose snapshots the viewer renders. Chromium drops screenshots too: one rule needs no knowledge of which engine leaks, the DOM snapshots show the page at every step, and the visual-regression specs attach their own expected, actual and diff images. The Vitest browser files (`pnpm test:preview-browser`) and the e2e flows (`agent-e2e/flows/browser.ts`) launch browsers themselves and record no trace. Not tested: a config value, read by Playwright; the evidence is the Mac run below.
- T2. On macOS the browser test commands (`pnpm test:components`, `test:preview-browser`, `test:e2e:flows`, `test:native:browser`, the live-cache browser run) and the whole release gate run `caffeinate -d -i -u -w <pid>` for their own run: `-u` wakes a display that already sleeps, and `-d -i` hold display and idle sleep off until the process exits, however it exits. `-d` alone leaves a sleeping display asleep (the 0.3.47 gate), and `-u` alone lets it sleep again. Elsewhere nothing starts, and a Mac without `caffeinate` still runs the tests with a warning. (`scripts/lib/display-awake.test.mjs`, with a stubbed spawn.)
- T3. Why the display must be on, apart from the leak: while the display sleeps, some WebKit page loads never send their request. The trace of each such test ends at `navigating to "http://127.0.0.1:6175/...", waiting until "load"` with no network entry at all, and the test times out in `page.goto` (often also in closing its context). WebKit reaches 127.0.0.1 directly, not through the system proxy (checked with `lsof`). Not tested by a unit test: the evidence is the paired runs below.
- T4. The visual-regression scene (`visual-surfaces.spec.ts`) keeps baselines for darwin only, so the Mac's half of a split gate (`--browsers webkit`) runs it as its own part, `components:visual`: chromium-desktop against those baselines, with `ARC_VISUAL_BASELINES=required` so a missing baseline fails instead of skipping, and `--update-snapshots=none` so no run writes one. The component shards leave the scene out (`--grep-invert`), and a receipt covers `components:visual` only from the Mac. Before this, the Linux half skipped it for want of baselines and the Mac half ran no Chromium project, so four stale routines baselines passed the 0.3.55 gate. (Tests: `release-gate.test.mjs` the Mac part and the receipts; a changed and a deleted baseline fail the part, 2026-12-13.)

## Evidence
2026-12-10, the Mac (up 2 days, no reboot), the seven WebKit component projects with screenshots off and no caffeinate, 18:13 to 18:30: 1106 passed, 142 skipped, 0 retries. Wired memory moved between 2.19 and 2.69 GB during the run and was 2.07 GB after it (2.45 GB before); swap went from 1149 to 1141 MB. The earlier gates on 2026-12-10 ran with the display off (`pmset -g log`) and screenshots on: 14 retries in the 03:18 components run, 3 and 4 in the 07:43 and 07:58 shards.

2026-12-11, the page-load hangs. The 0.3.47 gate (screenshots off, `caffeinate -d -i`) still needed 11 retries in components, each a `page.goto` that never sent its request. It ran 21:27 to 21:47 while the display had been off since 19:28, and `-d` does not wake it. The seven WebKit projects, 2 workers, retries 0:

| Display | caffeinate | Hangs | Result |
|---|---|---:|---|
| on | `-d -i` (`pnpm test:components`) | 0 | 1106 passed |
| on | `-d -i`, the gate's three WebKit tiers side by side | 0 | components 1106, preview 27, e2e-webkit 114 passed |
| off (`pmset displaysleepnow`) | none | 13 | 1093 passed, 13 failed in `page.goto`; swap flat |
| off at the start | `-d -i -u` | 0 | display on within a second; 1105 passed, 1 unrelated assertion failure (`session-notifications.spec.ts:66`, two notices instead of one) |

Earlier, 2026-12-10: the same run with the display asleep could not be made then. `pmset displaysleepnow` turned it off, but it came back on within the same second because a remote-desktop session (airhand, "a remote session is active") holds a display assertion. So this run separates the change from the earlier gates only as the gates now run: display on and screenshots off. Showing that screenshots off is enough on its own needs the run again with no remote session connected: the WebKit projects through `playwright test` directly, because `pnpm test:components` holds the display awake.
