# Test routing: browser runs on the Mac
Module: test support. The Playwright configs (`agent-remote-lab/playwright.components.config.ts`, `agent-remote-lab/e2e/session-live-cache.playwright.config.ts`, `agent-e2e/playwright.native.config.ts`, `agent-remote-debugger/playwright.config.ts`), `scripts/run-tests.mjs`, `scripts/release-gate.mjs` and `scripts/lib/display-awake.mjs`. Real Apple WebKit runs on the Mac; builds, verify and Chromium run on the Linux tester.

| Clauses | Gaps when written | Closed by a test | Not tested, with the reason |
|---:|---:|---:|---:|
| 2 | 0 | 0 | 1 |

## Why
On 2026-12-10 the owner found the cause of the Mac swap storms and of the WebKit page loads that needed retries (7 to 19 per gate): Playwright WebKit trace screenshots taken while the display sleeps leak IOSurface memory held by the kernel, so no process shows it in `top`. It is a macOS issue; Playwright's maintainers reproduced it on 1.63 and 1.64, and upgrading does not help. Both storms hit while the display was off. `trace: 'retain-on-failure'` records a screenshot for every action of every test and deletes it only when the test passes, so every WebKit run leaked.

## Clauses
- T1. Traces keep DOM snapshots and take no screenshots, in every Playwright config and every browser: `trace: { mode: 'retain-on-failure', screenshots: false }`. A failure still has a trace whose snapshots the viewer renders. Chromium drops screenshots too: one rule needs no knowledge of which engine leaks, the DOM snapshots show the page at every step, and the visual-regression specs attach their own expected, actual and diff images. The Vitest browser files (`pnpm test:preview-browser`) and the e2e flows (`agent-e2e/flows/browser.ts`) launch browsers themselves and record no trace. Not tested: a config value, read by Playwright; the evidence is the Mac run below.
- T2. On macOS the browser test commands (`pnpm test:components`, `test:preview-browser`, `test:e2e:flows`, `test:native:browser`, the live-cache browser run) and the whole release gate hold `caffeinate -d -i -w <pid>` for their own run: display and idle sleep are held until the process exits, however it exits. `-u` alone wakes the display once and lets it sleep again. Elsewhere nothing starts, and a Mac without `caffeinate` still runs the tests with a warning. (`scripts/lib/display-awake.test.mjs`, with a stubbed spawn.)

## Evidence
2026-12-10, the Mac (up 2 days, no reboot), the seven WebKit component projects with screenshots off and no caffeinate, 18:13 to 18:30: 1106 passed, 142 skipped, 0 retries. Wired memory moved between 2.19 and 2.69 GB during the run and was 2.07 GB after it (2.45 GB before); swap went from 1149 to 1141 MB. The earlier gates on 2026-12-10 ran with the display off (`pmset -g log`) and screenshots on: 14 retries in the 03:18 components run, 3 and 4 in the 07:43 and 07:58 shards.

Not shown yet: the same run with the display asleep. `pmset displaysleepnow` turned it off, but it came back on within the same second because a remote-desktop session (airhand, "a remote session is active") holds a display assertion. So this run separates the change from the earlier gates only as the gates now run: display on and screenshots off. Showing that screenshots off is enough on its own needs the run again with no remote session connected: the WebKit projects through `playwright test` directly, because `pnpm test:components` holds the display awake.
