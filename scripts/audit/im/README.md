# IM-standard audit probes

These are the probes behind `docs/superpowers/specs/2026-12-12-im-standard-audit.md`. They use the Lab package's Playwright, headless, to drive this checkout's `pnpm local` instance in Chromium and real Apple WebKit. Each probe runs at desktop size (1440 × 900) or phone size (390 × 844, touch). They are manual probes and are not part of `pnpm test`.

## Before measuring

1. Run everything from the checkout root, with Node 22 (`export PATH=/opt/homebrew/opt/node@22/bin:$PATH`).
2. Start the instance with `pnpm local up`. Journals are on by default, as in production.
   - In some agent sandboxes the runner exits about 10 minutes after `up`. If a probe fails with `pnpm --silent local status` exit 3, run `up` again.
3. Prepare the chats once:
   - `node scripts/audit/im/create.mjs` adds three assistants: Claude, Claude and Codex. Their names are random, so read them from its output.
   - `node scripts/audit/im/seed.mjs <name A> <name B>` gives each chat a first long reply.
   - Add a few more turns per chat so it is longer than a screen: `node .agents/skills/prepare-arc-local/scripts/cli-turn.mjs --session <address> "Without using any tools, write a numbered list of 30 short lines about rivers."`
   - `agent-remote-controller-dev session list` gives each session's address.
4. Set the chat names and the address of chat A for every probe:

   ```bash
   export CHAT_A=<name A> CHAT_B=<name B> ADDR_A=<hostId/claude/sessionId of A> SEARCH_TERM=<a word from an old reply in A>
   ```

## Probes

Evidence goes to `.tmp/audit/`.

| Probe | Measures | Run |
|---|---|---|
| `audit.mjs` | Every area in turn. `STEPS` picks some of them (`open,switch,send,send2,unread,offline,history,search`). `VIDEO=1` records a video. Writes `results.json` and screenshots. | `node scripts/audit/im/audit.mjs <chromium\|webkit> <desktop\|phone> .tmp/audit/run-<engine>-<layout>` |
| `switch.mjs` | Chat-switch latency, timed frame by frame inside the page. Covers the first open on a new device (gap A1) and the warm switches after a reload. | `node scripts/audit/im/switch.mjs <engine> <layout>` |
| `scroll-unread.mjs` | Reading position across switches, an arrival while scrolled up, and unread after the owner's own message (gaps B1 and G1). Each run sends words of its own (`ARRIVAL…`, `SECOND…`) and stops if its arrival never shows, so a reply an earlier run left in the chat is never taken for this run's (the N7 probe error). | `node scripts/audit/im/scroll-unread.mjs <engine> <layout> $ADDR_A` |
| `firstsend.mjs` | WebSocket and HTTP traffic around a first send from a new device. Writes `.tmp/audit/firstsend.json`. | `node scripts/audit/im/firstsend.mjs [name] [delay ms]` |
| `resume.mjs` | Chromium phone only: a cold start and a reopen at 4× CPU, and a frozen page that is resumed. CDP freeze keeps the WebSocket open, so the freeze result is weak. | `node scripts/audit/im/resume.mjs $ADDR_A` |
| `sleep.mjs` | Puts assistants to sleep with "Let it sleep", so the next probe opens dormant assistants (gap A1). Wait 20 s before sending to one: a send in the seconds after is the slow path N2 of the re-measure. | `node scripts/audit/im/sleep.mjs $CHAT_A $CHAT_B` |
| `phone-position.mjs` | Gap G1: the phone's reading position across a switch, scrolled with wheel input. A script that sets `scrollTop` is reset on the phone layout, so `audit.mjs` and `scroll-unread.mjs` cannot measure it there. | `node scripts/audit/im/phone-position.mjs <engine>` |
| `history.mjs` | Gap G2: a chat longer than one page, scrolled to its start with the wheel; times each older page. Give the chat more than 100 rows first. | `node scripts/audit/im/history.mjs <engine> <layout> $CHAT_B` |
| `rows.mjs` | The chat list on a new device: each row's state, sentence and time at 0.5 s and 8 s. | `node scripts/audit/im/rows.mjs <engine> <layout>` |
| `markread.mjs` | Mark all read on a desktop through the chat list's ⋯ menu, Mark as unread by a long press on a phone, Edit > Read all: the time until each of two devices shows the rows, title count and app badge, with a log of every change (a flash back shows there). | `node scripts/audit/im/markread.mjs <engine> $ADDR_A <address of B>` |
| `bgline.mjs` | The background-work line: asks chat A (Claude) to start a 40-second command in the background and records the line, header and row every 250 ms until the line goes. `LOCALE=zh-CN` (with `CHAT_A` in Chinese) reads 后台运行中. | `node scripts/audit/im/bgline.mjs <engine> <layout>` |
| `recover.mjs` | Kills the instance's Controller while a reply streams (the local site stops with it), runs `pnpm local up --no-build`, records what the open page says until it is live, then sends turn 2 without a reload. The case where the CLI outlives the Controller (E54) does not happen locally: the runner ends the Controller's process group. | `node scripts/audit/im/recover.mjs <engine> <layout>` |
| `send-from-divider.mjs` | An own send from a chat opened at its New messages divider: where the view is 0.3, 1 and 3 s later. Give chat A an unread reply longer than a screen first. | `node scripts/audit/im/send-from-divider.mjs <engine> <layout>` |
| `arrival-up.mjs` | A reply that arrives while scrolled up: whether it is in the page at all, and the pill, every 2 s. WebKit renders no off-screen new rows until the pill is tapped, which is why `scroll-unread.mjs` stops there on WebKit desktop. | `node scripts/audit/im/arrival-up.mjs <engine> <layout> $ADDR_A` |
| `send-flash.mjs` | The own bubble frame by frame for 4 s after a send: count, position, opacity and text length. | `node scripts/audit/im/send-flash.mjs <engine> <layout>` |
| `media.mjs` | Media links in a chat's last reply: taps each on a first visit (no service worker yet) and again after a reload (the worker controls the page), and records the viewer's status and the video's state every 100 ms until 1 s has played. `DEBUG=1` logs the stream requests and any 5xx. Put the videos in the instance workspace and have the assistant reply with links to them first. | `node scripts/audit/im/media.mjs <engine> <layout> <chat name> <link text>...` |
| `viewer.mjs` | Where the viewer of a link in a bot's chat opens: its box, the element that hides it, and whether Back (phone) or another row (desktop) still answers. | `CHAT=<name> node scripts/audit/im/viewer.mjs <engine> <layout> <link text>` |
| `notify.mjs` | Chromium desktop, notifications granted, two tabs on chat B: every reminder either tab or the worker shows, and chat A's row, across a reply, a background job and a reply while A is open in tab 1. Uses Chromium's full headless build: the default shell denies notifications. | `node scripts/audit/im/notify.mjs $ADDR_A [locale]` |
| `empty.mjs` | A chat's row and every text and button its conversation shows at 0.5 s and 3 s; for an empty chat (N16). `LOCALE=zh-CN` reads the Chinese page, where the assistants have Chinese names. | `node scripts/audit/im/empty.mjs <engine> <layout> <chat name>` |
| `header-open.mjs` | The header's state word every 100 ms for 6 s as a chat opens in a new context; run `sleep.mjs` first for a sleeping assistant (N13). | `node scripts/audit/im/header-open.mjs <engine> <layout> <chat name>` |
| `viewer-close.mjs` | N18: a link in a bot's chat opens a viewer on screen with its × on top; × closes it, the focus goes back to the link, and Back (phone) or another row (desktop, `OTHER=<name>`) answers. | `node scripts/audit/im/viewer-close.mjs <engine> <layout> "<link text>" <chat name>` |
| `lazy-surface.mjs` | Item 118: the file viewer's code chunk is refused (service workers blocked); the tap leaves a non-modal card with Retry and Close, the composer still types, and Retry after the network returns opens the viewer. | `node scripts/audit/im/lazy-surface.mjs <engine> <layout> "<link text>" <chat name>` |
| `files.mjs` | Item 122: files a conversation produced, opened from a bot's chat; the viewer's state every 50 ms until it settles. `WAIT=<ms>` waits after the chat opens before the first tap (N25). | `node scripts/audit/im/files.mjs <engine> <layout> <chat name> <link text>...` |

## Notes

- Run all four combinations of engine and layout. Use Chromium for the offline rows: Playwright's `setOffline` does not close an open WebSocket in WebKit.
- A first open on a new device means a new browser context, and every probe run gets one. Gap A1 depends on whether the assistant is dormant, so record its presence before you run.
- Give every Playwright read inside a polling loop a short `timeout`. A locator that waits for its 30-second default makes the loop look like the product is slow.
- Each `status` call and each new browser context signs in once, and the site allows 30 sign-ins a minute. Do not run probes in a tight loop.
- The phone table for gap A1 also needs a real iPhone, using the installed PWA against production. These probes cannot measure that.
