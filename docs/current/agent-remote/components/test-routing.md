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
Pending: a WebKit components run on the Mac with the display allowed to sleep, kernel memory and swap read before and after, and the retries counted against the earlier gates.
