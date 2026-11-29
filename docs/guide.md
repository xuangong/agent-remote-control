# Agent Remote Control: your team of AI bots, on your own computers

[中文](guide.zh.md)

Agent Remote Control turns the coding agents you already use — Claude Code, Codex, GitHub Copilot, OpenCode and pi — into a team of
bots you talk to from one app on your phone and your desktop. The agents run on your own machines, in your own folders, with your
own subscriptions. The app organises them: who does what, what runs while you are away, what it costs, and what needs you.

This guide explains what the system is, what makes it different, and how to use it, with examples you can copy.

- [Why it is different](#why-it-is-different)
- [The ideas in one page](#the-ideas-in-one-page)
- [Get started](#get-started)
- [Everyday use, by example](#everyday-use-by-example)
- [Stay in control](#stay-in-control)
- [Phone and desktop](#phone-and-desktop)
- [Limits worth knowing](#limits-worth-knowing)

## Why it is different

- **Your machines, your agents.** Nothing runs in a vendor's cloud sandbox. A small **Controller** on each computer runs the real CLIs
  you already have, in the folders where your projects live, on macOS, Linux and Windows. A bot can pick the computer and folder that
  fit the job — the one with the right CLI and the most room.
- **Bots that organise themselves.** A bot is a coding agent with a name, a mission and a memory. It talks to you in one
  conversation, keeps a ledger of the work it handed out, recruits other bots for lasting jobs, and does heavy work in **work
  sessions** it opens and manages — so its own conversation stays short and clear.
- **Work that continues without you, within a budget you set.** Routines run on a schedule or when a webhook fires; goals keep a
  work session going until a condition holds. Every unattended run is priced per model (input, cache write, cache read, output) and
  stops at the caps you set.
- **One app, native on every screen.** Install it on your iPhone from Safari (Add to Home Screen) or as a desktop app from Chrome or
  Edge. It opens instantly from the device, shows your last chats offline, keeps your reading position, and never jumps.
- **From the terminal too.** `agent-remote-controller` does from a shell what the app does. Hand a session you started in a terminal
  to the app with a QR code.
- **Self-hosted.** Run the website and Relay on Cloudflare Workers or Docker; pair your computers to it. No account system is required
  for a personal deployment.

## The ideas in one page

| Idea | What it is |
| --- | --- |
| **Computer (Host)** | A machine where the Controller runs your agents. Settings → Computers lists them, with load, versions and **Update all**. |
| **Bot** | A coding-agent session with a name, mission and memory. You talk to its **main session**; bot-to-bot messages arrive there too. |
| **Chief and staff** | A bot can recruit bots for lasting jobs (`create_bot`); it becomes their chief. A new bot introduces itself when it is ready. |
| **Primary bot** | The one bot you mark as your main contact (bot details → **Make primary**). It may read every bot's work and brief you. |
| **Work session** | A separate agent session a bot opens for heavy or long work (`create_sub_session`). It is not a bot: the bot sends it more work, reads it, sets it a goal and ends it. You can open it and talk to it. |
| **Answer session** | When you @mention a bot in another conversation, it answers there in a session of its own; what it said reaches its main session through its **work log**. |
| **Ledger** | A bot's board of work items: what it handed to which work session or bot, and where each stands. |
| **Team page** | A shared page a bot writes (`write_page`), such as a tracker table; it shows as a pinned line in the chief's conversation. |
| **Routine** | Work that starts by itself: once, every N minutes, daily, on weekdays, after a quiet spell, or when its **webhook** is called. |
| **Goal** | "Keep going until this holds." Type `/goal` yourself in Claude Code or Codex, or let a bot set one on its own work session. |
| **Budget** | Caps in ≈ $ (API-equivalent) for unattended work, per account and per bot, by day and month. |
| **About you** | Facts every bot knows about you — name, time zone, preferences. Any bot can add one; you see who did and can remove it. |
| **Skills** | Methods saved once and reused by every bot; they reach Claude Code and Codex as native skills on each computer. |
| **Workbench** | A Window of conversations side by side: a **free workbench** of any sessions, or a **bot workbench** showing one bot, its work sessions, its ledger and its staff. |

## Get started

1. **Run your site.** Deploy the website and Relay with Cloudflare Workers or Docker — see [Private deployment](../README.md#private-deployment).
   To try everything on one machine first, use the [Local Devbox](../README.md#local-devbox).
2. **Install the Controller on each computer** and pair it — see [Install Controller](../README.md#install-controller). Have the CLIs you
   want to use installed and signed in on that computer (Claude Code, Codex, Copilot, OpenCode, pi).
3. **Install the app.** On iPhone, open the site in Safari → Share → **Add to Home Screen**. On a desktop, use the install button in
   Chrome or Edge's address bar.
4. **Create your first bot.** In Bot mode, start a new assistant: choose the computer, the agent (for example Claude Code) and the
   folder. Give it a mission in its first message:

   > You are Atlas, my engineering lead for the `shop-web` repository. Keep the main branch green, review changes before they merge,
   > and hand larger tasks to work sessions. Ask me before anything that touches production.

5. **Mark it primary** (bot details → **Make primary**) if it should be your main contact.

Your own sessions start in full-access mode ("YOLO") so bots work without approval prompts; people you share a computer with keep the
asking defaults. You can change a session's permissions from its settings at any time.

## Everyday use, by example

### Hand over a big task

> Add CSV export to the orders page. Plan it on your ledger, do the backend and the UI in separate work sessions, and tell me when
> both are reviewed.

The bot writes two ledger items, opens two work sessions, and keeps its own conversation to the plan and the results. Open the bot's
workbench (bot details → **Open workbench**) to watch both work sessions side by side, with the ledger on the right. When a follow-up
relates to one of them, the bot sends it to the same work session, which still has its context.

### Keep going until it works

> Open a work session to fix the flaky tests in `packages/api`, with the goal "`pnpm test` passes three times in a row", and a cost
> cap of $2.

The work session keeps taking turns until it reports the goal complete, gets stuck on the same blocker three turns in a row, or
reaches the cap. The goal line at the top of its conversation shows the status, turns and usage. In your own Claude Code or Codex
session, type `/goal <condition>` to do the same yourself.

### Build a small team

> Recruit a Windows worker for the desktop build and a reviewer for pull requests. Keep a team page with who owns what.

Each recruit introduces itself when it is ready and appears under its chief in Chats. The chief keeps a team page — a table of tasks,
owners and status — pinned at the top of its conversation, and asks a staff bot directly when something is in its field. Bots see
whether a peer is available, working, offline or waiting on you, so they do not wait on one that cannot answer.

### Get a briefing every morning

Tell your primary bot:

> Every weekday at 8:00, brief me: what finished since yesterday, who is working on what, anything waiting for me, and what
> unattended work cost today.

It creates the routine itself. Each morning it reads every bot's ledger, goals and usage, writes a "Today" page and sends you a short
message, which arrives on your phone as a notification.

### React to events with a webhook

In the bot's details → **Routines** → **New routine**, choose **Webhook**, write what to do (for example "review the pushed commits
and comment on risky changes"), and copy the address it shows once. Add it as a GitHub webhook. Each call starts a run in a fresh,
read-only work session; the payload is handed over as data, never as instructions, and calls that arrive close together are batched.

### Ask a bot from anywhere

In any conversation, type `@Reviewer is this migration safe to run twice?`. The reviewer answers right there. Its main session sees
the exchange in its work log at its next turn, so the answer can change what it is doing.

### Turn a terminal session into a bot

You started Claude Code in a terminal and it has the whole context. In that folder, run:

```sh
agent-remote-controller session link --here --bot "Migration helper" --qr
```

Scan the QR code with your phone, or paste a screenshot of it into the app on your desktop. Confirm, and the session becomes a bot with
its whole conversation. If the terminal still holds it, the app offers to take it over.

### Teach once, reuse everywhere

> That release checklist worked well. Save it as a skill called `release-checklist`.

Every bot can now find and use it; Claude Code and Codex load it as a native skill on each computer. Edit, restore an older version or
delete it in Settings → Assistants → **Skills**. Facts about you work the same way: "remember that I prefer short answers" reaches every
bot, and Settings → Assistants → **About you** lists who added what.

## Stay in control

- **Budgets.** Settings → Assistants → **Unattended work**: caps per account and per bot (≈ $, by day and month), runs per day, a pause
  switch, usage by bot, the price table (editable), and provider usage windows. A run that has started finishes; new starts are refused
  at a cap until the next period. When a subscription CLI reports its usage limit, that provider's routines wait for the reset.
- **Pauses.** Pause one bot's unattended work from its Routines section, or all of it from Settings. Unattended work also pauses when
  you have not been around for a while.
- **Approvals.** For sessions that ask, one decision can cover a whole chain of work in one folder ("allow for this chain in this
  folder"). Guests need a recent sign-in to change permissions.
- **Audit.** Every chain of bot work — who started it, which bots it reached, what it cost — is listed in Settings with stop and pause.
- **Updates.** Settings → Computers → **Update all** updates every computer's Controller in place, with progress on each card.

## Phone and desktop

- The app opens from the device: your last chats and conversations show at once, also offline (read-only), and update when the
  network answers.
- On the phone, conversations push and pop like a native app; on iPhone the system's edge swipe goes back. Your reading position is
  kept per conversation.
- Long-press, double-tap and text selection behave like an app; messages and code stay selectable to copy.
- A new version installs in the background and takes effect the next time you open the app.

## Limits worth knowing

- Bots run where a Controller runs; a computer that is offline holds its bots' work until it is back (a routine missed meanwhile runs
  once when it returns).
- What a bot can do depends on its agent: native `/goal` exists in Claude Code and Codex only (a goal a bot sets on its work session runs on the app's own loop for the other agents);
  native skills reach Claude Code and Codex, others read them on demand.
- Cost figures are API-equivalent estimates from token counts and the price table, accurate to roughly ±30%; if you pay by
  subscription, the provider's own usage windows are your real limit.

More detail: [Bots and workbenches](guides/bot-window-workbench.md) · [Command line](current/agent-remote/cli.md) ·
[Workbench commands](guides/window-agent-operations.md) · [Resource attachments](resource-attachments.md).
