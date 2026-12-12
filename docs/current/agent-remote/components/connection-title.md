# Connection title: the connection state on every screen
Module: `agent-remote-lab/src/kernel/connection-title.ts` (the rule, the page's connection source `useConnectionView` and the last-known words), `kernel/ConnectionTitle.tsx` (the one top-bar indicator and the claim of a top bar), `GatewayController.tsx` (feeds it from the browser's network events and the activity channel's link, and shows it over the page when no top bar claims it), `features/chats/AssistantTopBar.tsx` (the conversation's title), `agent-client/src/replica/send-state.ts` (`describe` and its `waiting` reason) with `agent-client-web/src/react/send-network.ts` and `OutgoingMessageItem.tsx`. Tests: `connection-title.test.ts`, `GatewayController.test.tsx` (the connection title), `AssistantTopBar.test.tsx`, `send-state.test.ts`, `OutgoingMessageItem.test.tsx`, and the component spec `e2e/components/connection-title.spec.ts` (Chromium and WebKit, desktop and phone, English and Chinese). Design source: gaps C1 to C3 and slice R3 of the IM-standard audit (`docs/superpowers/specs/2026-12-12-im-standard-audit.md`).

| Clauses | Gaps when written | Closed by a test | Not tested, with the reason |
|---:|---:|---:|---:|
| 9 | 3 | 9 | 0 |

## Purpose
- T1. The page shows its connection the way IM apps do: within about a second of losing it, the title of whatever screen is open says "Waiting for network…" / "等待网络…" or "Connecting…" / "连接中…", on a phone and on a desktop alike, and the words leave by themselves when the link is back. A status that cannot be confirmed is never shown as current.

## Inputs and outputs
- T2. One connection source, `useConnectionView` in the gateway, over the facts of `relayLinkView` (target T5): the browser's `online`/`offline` events and the activity channel's link (`up`, `down`: its heartbeat or open deadline failed). It gives `waiting_network` while the browser reports no network, at once; `connecting` while the link is down with a network, after a grace of 800 ms so a quick socket swap does not flash; nothing while the link is up or while the Relay asks to sign in again (that has its own notice). It carries `lastLiveAt`, the moment the link was last up (absent when this page was never connected), and is refreshed every 30 s while down. (Tests: `connection-title.test.ts` rule table; `GatewayController.test.tsx` "says Waiting for network at once…", "says Connecting within a second…".)

## States and transitions
- T3. The indicator is one component, `ConnectionTitle`, with a turning mark (still under reduced motion). A top bar on screen claims it (`useConnectionTitle(shown)`) and shows it in its own title; while no top bar claims it the gateway shows it in a capsule over the middle of the page's top bar, which takes no clicks and moves no layout. The conversation's top bar claims it while it is on screen (Bot mode visible, not covered by Settings, the conversation shown); every other screen (the list, Windows, Settings, the welcome) gets the capsule. (Tests: `GatewayController.test.tsx` "leaves the page's top to a top bar on screen…"; `connection-title.spec.ts` both tests.)
- T4. The conversation's title, while the connection is down, says the connection words in place of the assistant's state, so it never says "Working" offline; the sync words (V13) give way to it too. The state is read as the last one known with its age, "Last known: Working, 2 min ago" / "最后在线时：忙碌，2 分钟前" (just now under a minute, minutes under an hour, the time of day after), as the line's tooltip and accessible description and as the avatar dot's name. When the link is back the state is current again. (Tests: `AssistantTopBar.test.tsx` "says the connection in the title while it is down…"; `connection-title.test.ts` last-known words; `connection-title.spec.ts` conversation test.)
- T5. While the connection is down no live status on the page looks live: the gateway marks its content `data-connection`, and every presence dot keeps its colour dimmed and grey with its pulse or breath stopped, and the account's link dot is grey. (Tests: `GatewayController.test.tsx` `data-connection` set and cleared; `connection-title.spec.ts` screenshots under `CONNECTION_SHOTS`.)
- T6. A send's words follow the connection as well as its state: `describe(state, delivery, t, network)` gives `waiting: true` and "Waiting for network" / "等待网络" for a message still `sending` while the device has none (the IM clock), and "Sending…" again when it is back; the other states keep their words, and nothing about the send state changes. The page's network reaches the timeline through `SendNetworkContext`, which the gateway sets from the connection source. (Tests: `send-state.test.ts` "without a network…"; `OutgoingMessageItem.test.tsx`; `connection-title.spec.ts` conversation test.)

## Limits
- T7. Shown within 1 s: `waiting_network` at the `offline` event, `connecting` at 800 ms of a down link; gone at the event that brings the link back. (Tests: `connection-title.test.ts` grace bound; `connection-title.spec.ts` asserts each change within 1 s in Chromium and WebKit.)

## Errors and refusals
- T8. The detailed device-link notice with Retry and Sign in (decision 5: the sidebar's foot, or the top of a page without a sidebar, after 5 s) is unchanged and is not the title: the title never offers an action, and the sign-in state shows no connection title. (Tests: `GatewayController.test.tsx` "says Offline 5 s after…", the rule table's sign-in rows.)

## Guarantees
- T9. The title's words are not per-session connection words (target T5 forbids those, `SESSION_CONNECTION_WORDS`): they speak for the whole page, once. (Test: `GatewayController.test.tsx` checks the notice against `SESSION_CONNECTION_PATTERN`; "Waiting for network" and "Connecting" are not in the list.)

| Clause | Test(s) that prove it |
|---|---|
| T1 | `connection-title.spec.ts` (all projects) |
| T2 | `connection-title.test.ts` rule table; `GatewayController.test.tsx` the connection title |
| T3 | `GatewayController.test.tsx` claim test; `connection-title.spec.ts` |
| T4 | `AssistantTopBar.test.tsx`; `connection-title.test.ts`; `connection-title.spec.ts` |
| T5 | `GatewayController.test.tsx` (`data-connection`) |
| T6 | `send-state.test.ts`; `OutgoingMessageItem.test.tsx`; `connection-title.spec.ts` |
| T7 | `connection-title.test.ts`; `connection-title.spec.ts` |
| T8 | `GatewayController.test.tsx` device link indicator |
| T9 | `GatewayController.test.tsx` |
