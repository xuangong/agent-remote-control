# Agent Remote Control: your team of AI bots, on your own computers

[中文](guide.zh.md)

Agent Remote Control turns the coding agents you already use — Claude Code, Codex, GitHub Copilot, OpenCode and pi — into a team of
bots you talk to from one app on your phone and your desktop. The agents run on your own machines, in your own folders, with your
own subscriptions. The app (called **Orchard**) organises them: who does what, what runs while you are away, what it costs, and what
needs you.

<table>
<tr>
<td valign="top"><img src="images/guide/desktop-conversation.png" width="560" alt="Desktop: Orchard on desktop and phone: a chat with Atlas, the primary bot, delivering a morning briefing"></td>
<td valign="top"><img src="images/guide/phone-conversation.png" width="190" alt="Phone: Orchard on desktop and phone: a chat with Atlas, the primary bot, delivering a morning briefing"></td>
</tr>
</table>

This guide is a short manual with the pitch on top. Every screenshot is rendered by `pnpm docs:guide-images` from the Workbench's fixture pages: the bots Atlas, Reviewer and Windows Worker
working on a small demo repository (`shop-web`), so the images always show the current interface. The desktop shot is on the left, the phone on the right.

- [Why it is different](#why-it-is-different)
- [The ideas in one page](#the-ideas-in-one-page)
- [Manual](#manual)
  1. [Install the app](#1-install-the-app)
  2. [Pair a computer](#2-pair-a-computer)
  3. [Create a bot](#3-create-a-bot)
  4. [Talk to it and watch it work](#4-talk-to-it-and-watch-it-work)
  5. [Open a bot workbench](#5-open-a-bot-workbench)
  6. [Recruit a staff bot](#6-recruit-a-staff-bot)
  7. [Set a goal](#7-set-a-goal)
  8. [Create a routine, and a webhook routine](#8-create-a-routine-and-a-webhook-routine)
  9. [Set budgets and read usage](#9-set-budgets-and-read-usage)
  10. [Make a primary bot and get a daily briefing](#10-make-a-primary-bot-and-get-a-daily-briefing)
  11. [@mention a bot elsewhere](#11-mention-a-bot-elsewhere)
  12. [Hand a terminal session over](#12-hand-a-terminal-session-over)
  13. [Save skills and tell the bots about you](#13-save-skills-and-tell-the-bots-about-you)
  14. [Update all computers](#14-update-all-computers)
  15. [Pause unattended work](#15-pause-unattended-work)
- [Troubleshooting](#troubleshooting)
- [Limits worth knowing](#limits-worth-knowing)

## Why it is different

- **Your machines, your agents.** Nothing runs in a vendor's cloud sandbox. A small **Controller** on each computer runs the real CLIs
  you already have, in the folders where your projects live, on macOS, Linux and Windows. A bot can pick the computer and folder that
  fit the job — the one with the right CLI and the most room.
- **Bots that organise themselves.** A bot is a coding agent with a name, a mission and a memory. It talks to you in one
  conversation, keeps a ledger of the work it handed out, recruits other bots for lasting jobs, and does heavy work in
  **sub-sessions** it opens and manages — so its own conversation stays short and clear.
- **Work that continues without you, within a budget you set.** Routines run on a schedule or when a webhook fires; goals keep a
  sub-session going until a condition holds. Every unattended run is priced per model (input, cache write, cache read, output) and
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
| **Bot (assistant)** | A coding-agent session with a name, mission and memory. You talk to its **main session**; bot-to-bot messages arrive there too. |
| **Chief and staff** | A bot can recruit bots for lasting jobs; it becomes their chief and they show as "Staff of …". A new bot introduces itself when it is ready. |
| **Primary bot** | The one bot you mark as your main contact (details → **Setup** → **Primary assistant**). It may check in on its own and coordinates your other bots. |
| **Sub-session** | A separate agent session a bot opens for heavy or long work. It is not a bot: the bot sends it more work, reads it, sets it a goal and ends it. You can open it and talk to it. |
| **Answer session** | When you @mention a bot in another conversation, it answers there in a session of its own; what it said reaches its main session through its **Work log**. |
| **Ledger (Board)** | A bot's board of work items: what it handed to which sub-session or bot, and where each stands. |
| **Team page** | A shared page a bot writes, such as a tracker table; it shows as a pinned line in the conversation. |
| **Routine** | Work that starts by itself: every few minutes, every day, on chosen days, once, after a quiet spell, or when its **webhook** is called. |
| **Goal** | "Keep going until this holds." Type `/goal` yourself in Claude Code or Codex, or let a bot set one on a sub-session. |
| **Budget** | Caps in ≈ $ (API-equivalent) for unattended work, per day and per month, plus a limit on runs a day. |
| **About you** | Facts every bot knows about you — name, preferences. Any bot can add one; you see who did and can remove it. |
| **Skills** | Methods saved once and reused by every bot; they reach Claude Code and Codex as native skills on each computer. |
| **Workbench** | A Window of conversations side by side: a free workbench of any sessions, or a **bot workbench** showing one bot, its sub-sessions, its ledger and its staff. |

## Manual

The steps name the buttons exactly as the English app shows them. In **Settings → General → Language** you can switch the app to 中文;
the Chinese guide quotes the Chinese labels.

### 1. Install the app

Orchard is a web app that installs like a native one.

1. Open your site in a browser.
2. **iPhone or iPad:** in Safari tap Share, then **Add to Home Screen**, and open Orchard from the new icon. Only the Home Screen app
   can send you notifications on iOS.
3. **Desktop:** use the install button in the address bar of Chrome or Edge, or **Settings → General → Install Orchard → Install**
   when your browser offers it. In Safari on a Mac choose File → Add to Dock.
4. Optional: **Settings → Assistants → Notifications → Notify me on this device**, so a finished task or a question reaches you even
   when Orchard is closed.

<table>
<tr>
<td valign="top"><img src="images/guide/desktop-chats.png" width="560" alt="Desktop: Chats list with the primary bot Atlas and its staff Reviewer and Windows Worker"></td>
<td valign="top"><img src="images/guide/phone-chats.png" width="190" alt="Phone: Chats list with the primary bot Atlas and its staff Reviewer and Windows Worker"></td>
</tr>
</table>

The list is **Chats**: your bots, newest first, with an unread dot. On a phone the bottom bar switches between Chats, Windows and Me.
Groups and bots you hide from Chats wait in a **Hidden** section at the foot of the list, each with **Show in Chats**.

### 2. Pair a computer

1. **Settings → Computers → Pair a computer** shows a pairing key and the install command for macOS, Linux or Windows.
2. Run the command on the computer you want to connect and enter the key when the installer asks. Have the CLIs you want (Claude Code,
   Codex, Copilot, OpenCode, pi) installed and signed in on that computer.
3. The computer appears in Settings → Computers with its load, memory and disk.

<table>
<tr>
<td valign="top"><img src="images/guide/desktop-settings-computers.png" width="560" alt="Desktop: Settings, Computers: one computer online with its sessions, CPU and memory"></td>
<td valign="top"><img src="images/guide/phone-settings-computers.png" width="190" alt="Phone: Settings, Computers: one computer online with its sessions, CPU and memory"></td>
</tr>
</table>

No website yet? See [Private deployment](../README.md#private-deployment), or try everything on one machine with the
[Local Devbox](../README.md#local-devbox). Controller details: [Install Controller](../README.md#install-controller).

### 3. Create a bot

1. Press the **+** at the top of Chats, then **New assistant**.
2. Choose the **Provider** (for example Claude Code) and the **Workspace** folder — press **Browse…** to pick it on the computer — then
   **Start**.
3. Open the bot's details (the **Details** panel on a desktop; on a phone tap the bot's name at the top of its chat). The details have
   three tabs: **Now** (the board, sub-sessions, sessions, pages), **Routines** and **Setup**. Click the name to rename it; on **Setup**
   write its **Mission** and press **Save** (it is enabled once you changed the text).

<table>
<tr>
<td valign="top"><img src="images/guide/desktop-new-assistant.png" width="560" alt="Desktop: New assistant sheet: provider Claude Code, workspace shop-web"></td>
<td valign="top"><img src="images/guide/phone-new-assistant.png" width="190" alt="Phone: New assistant sheet: provider Claude Code, workspace shop-web"></td>
</tr>
</table>

A mission to copy:

> You are Atlas, my engineering lead for the `shop-web` repository. Keep the main branch green, review changes before they merge,
> and hand larger tasks to sub-sessions. Ask me before anything that touches production.

The bot reads its mission before every conversation, and other bots can see it.

<table>
<tr>
<td valign="top"><img src="images/guide/desktop-mission.png" width="560" alt="Desktop: Details: the Mission field and the Save button"></td>
<td valign="top"><img src="images/guide/phone-mission.png" width="190" alt="Phone: Details: the Mission field and the Save button"></td>
</tr>
</table>

Your own sessions start in full-access mode ("YOLO") so bots work without approval prompts; people you share a computer with keep the
asking defaults. You can change a session's permissions from its settings at any time.

### 4. Talk to it and watch it work

1. Open the bot in **Chats** and write in the **Message** box.
2. Replies stream in as they are written. "Used 3 tools" lines fold the tool work away; open one to see it. Background events (a routine
   that ran, a changed standing instruction) fold into one **Activity** line. In the details
   (**Setup**), **Process** sets how much of each turn shows: **Concise**, **Process** or **Full**.
3. When the bot needs you it asks right in the chat ("Atlas has a question") and the row shows **Wants to ask you something**.

Try:

> Add CSV export to the orders page. Plan it on your ledger, do the backend and the UI in separate sub-sessions, and tell me when
> both are reviewed.

The bot writes ledger items, opens sub-sessions, and keeps its own conversation to the plan and the results.

<table>
<tr>
<td valign="top"><img src="images/guide/desktop-ledger.png" width="560" alt="Desktop: Details: the Board (ledger) with the plan and work items"></td>
<td valign="top"><img src="images/guide/phone-ledger.png" width="190" alt="Phone: Details: the Board (ledger) with the plan and work items"></td>
</tr>
</table>

### 5. Open a bot workbench

1. In the bot's chat open its **⋯** menu (**More actions for Atlas**) and choose **Open workbench**.
2. The bot's conversation is on the left and its sub-sessions are tiles beside it. A tile's header is the bot's avatar, its name, one
   status chip and a menu; idle tiles fold into a narrow rail — click one to open it. The **Ledger** button at the top right opens the bot's ledger beside
   the tiles. **Open in chat** goes back.
3. On a phone the workbench is a list screen with the bot's name as its title and **Sessions** and **Ledger** as two segments. Sessions
   are grouped (the main conversation, **Needs you**, **Working**, **Idle**, **Added by you**), **Ended** sub-sessions fold away, and
   a row opens that conversation full screen; the system Back returns to the list.

<table>
<tr>
<td valign="top"><img src="images/guide/desktop-workbench.png" width="560" alt="Desktop: Bot workbench: Atlas's conversation and a sub-session whose goal is done, with the Ledger and Open in chat buttons"></td>
<td valign="top"><img src="images/guide/phone-workbench.png" width="190" alt="Phone: the bot workbench as a list screen: the main conversation and the sub-sessions, with Sessions and Ledger segments"></td>
</tr>
</table>

You can open a sub-session and talk to it like any conversation. The bot sends follow-up work on the same topic to the same
sub-session, which still has its context.

### 6. Recruit a staff bot

Ask the chief:

> Recruit a Reviewer that reviews changes in this repository, and a Windows Worker for the desktop build. Keep a team page with who
> owns what.

Each recruit introduces itself when it is ready and appears under its chief in Chats as "Staff of Atlas". The chief keeps a **team
page** — a table of owners and status — pinned at the top of its conversation (**Show page** / **Hide page**), and asks a staff bot
directly when something is in its field. The details (**Setup**) list the **Staff**, and each bot's **Chief** can be changed there
(**Change chief**). Bots see whether a peer is available, working, offline or waiting on you, so they do not wait on one that cannot
answer.

<table>
<tr>
<td valign="top"><img src="images/guide/desktop-team-page.png" width="560" alt="Desktop: The team page pinned in Atlas's conversation: owners, hosts and status"></td>
<td valign="top"><img src="images/guide/phone-team-page.png" width="190" alt="Phone: The team page pinned in Atlas's conversation: owners, hosts and status"></td>
</tr>
</table>

### 7. Set a goal

**Yourself:** in a Claude Code or Codex session type

```text
/goal npm test passes three times in a row
```

The session keeps taking turns until the goal holds. The goal shows as a line above the conversation with its status
(**Working toward it**, **Done**, **Blocked**…); **Pause**, **Resume** and **Clear goal** are on that line.

**By a bot, on a sub-session:**

> Open a sub-session to fix the flaky tests in `packages/api`, with the goal "`pnpm test` passes three times in a row" and a cost
> cap of $2.

The sub-session works until it reports the goal complete, gets stuck on the same blocker three turns in a row, or reaches the cap.
Open it from the workbench or from the details (**Sub-sessions**, listed as **Idle** and **Ended**) to see the goal line.

<p align="center"><img src="images/guide/phone-goal.png" width="220" alt="Phone: a conversation with its goal line above the messages"></p>

<table>
<tr>
<td valign="top"><img src="images/guide/desktop-sub-sessions.png" width="560" alt="Desktop: Details: the sub-sessions of Atlas, idle and ended"></td>
<td valign="top"><img src="images/guide/phone-sub-sessions.png" width="190" alt="Phone: Details: the sub-sessions of Atlas, idle and ended"></td>
</tr>
</table>

### 8. Create a routine, and a webhook routine

**A routine on a schedule** — either ask the bot ("Every weekday at 8:00, brief me…", see [step 10](#10-make-a-primary-bot-and-get-a-daily-briefing))
or create it yourself:

1. Open the bot's details, go to the **Routines** tab and press **New routine**.
2. Enter a **Name**, choose **When**: **Every few minutes**, **Every day**, **On days**, **Once**, **After quiet** or
   **When a webhook is called**, then write **What to do** and **Save**.
3. Each routine is a card with its name, an **Active** or **Paused** chip, when it runs and what its last run did. **Run test** runs it
   now; the **⋯** menu holds **Pause** / **Resume**, **History** (who set it, its model, its cost per run and every run), **Edit** and
   **Delete** (it asks first). The switch **Pause this bot's unattended work** at the top stops all of the bot's routines at once.

<table>
<tr>
<td valign="top"><img src="images/guide/desktop-routines.png" width="560" alt="Desktop: Routines of Atlas: a weekday briefing set by the bot and a quiet-time routine"></td>
<td valign="top"><img src="images/guide/phone-routines.png" width="190" alt="Phone: Routines of Atlas: a weekday briefing set by the bot and a quiet-time routine"></td>
</tr>
</table>

**A webhook routine** reacts to events, for example a GitHub push:

1. **New routine → When: When a webhook is called**, write what to do ("Review the pushed commits and comment on risky changes.")
   and **Save**.
2. The card shows the **Webhook address** once. Press **Copy** beside it and add it as a GitHub webhook. If it leaks, choose
   **New address** in the card's **⋯** menu: the old one stops working.
3. Each call starts a run in a fresh, read-only session; the payload is handed over as data, never as instructions, and calls that
   arrive close together are batched (at most one run every five minutes).

<table>
<tr>
<td valign="top"><img src="images/guide/desktop-webhook.png" width="560" alt="Desktop: The webhook address with a Copy button, shown once (an example address here)"></td>
<td valign="top"><img src="images/guide/phone-webhook.png" width="190" alt="Phone: The webhook address with a Copy button, shown once (an example address here)"></td>
</tr>
</table>

### 9. Set budgets and read usage

**Settings → Assistants → Unattended work**:

1. **Budget:** set **Per day**, **Per month** and **Runs a day**, then **Save** (it stays disabled until something changed). Leave a field empty for no limit. A run that
   has started finishes; new starts are refused at a cap until the period ends (**Allow … more today** lifts a daily cap once).
2. **Usage** shows today's and this month's cost, then a table of cost, tokens and runs per bot.
3. **Prices** is the per-model table (input, cache write, cache read, output; cards on a phone); add a row for a model that is not priced.
4. Set your **Time zone** and **Pause after days away** below the prices.

<table>
<tr>
<td valign="top"><img src="images/guide/desktop-unattended.png" width="560" alt="Desktop: Settings, Unattended work: pause switch and budget"></td>
<td valign="top"><img src="images/guide/phone-unattended.png" width="190" alt="Phone: Settings, Unattended work: pause switch and budget"></td>
</tr>
</table>

<table>
<tr>
<td valign="top"><img src="images/guide/desktop-usage.png" width="560" alt="Desktop: Usage by bot for today and this month"></td>
<td valign="top"><img src="images/guide/phone-usage.png" width="190" alt="Phone: Usage by bot for today and this month"></td>
</tr>
</table>

Figures are API-equivalent estimates, not what your provider bills you. When a subscription CLI reports its usage limit, that
provider's routines wait for the reset (**Provider usage limits**).

### 10. Make a primary bot and get a daily briefing

1. Open the bot's details, go to **Setup** and switch **Primary assistant** on (switch it off to remove the mark). Only a bot that reports to you can be primary.
2. Tell it:

> Every weekday at 8:00, brief me: what finished since yesterday, who is working on what, anything waiting for me, and what
> unattended work cost today.

The bot creates the routine itself (it shows under **Routines**; its **History** says "Set by the bot"). Each morning it reads the ledgers, goals and
usage and sends you a short message — a notification when you turned them on in step 1. Press **Test** on the routine to see one now.

<table>
<tr>
<td valign="top"><img src="images/guide/desktop-primary.png" width="560" alt="Desktop: Details: the primary bot setting"></td>
<td valign="top"><img src="images/guide/phone-primary.png" width="190" alt="Phone: Details: the primary bot setting"></td>
</tr>
</table>

### 11. @mention a bot elsewhere

1. In any conversation type `@` and pick a bot: `@Reviewer is the CSV export change safe to ship?`
2. The Reviewer answers right there ("Reviewer answered", folded — open it to read). Its main session sees the exchange in its
   **Work log** at its next turn, so the answer can change what it is doing. The bot's details list the sessions that are **Answering
   now**; each closes an hour after the last question.

<table>
<tr>
<td valign="top"><img src="images/guide/desktop-mention.png" width="560" alt="Desktop: An @mention answered by the Reviewer inside another bot's chat"></td>
<td valign="top"><img src="images/guide/phone-mention.png" width="190" alt="Phone: An @mention answered by the Reviewer inside another bot's chat"></td>
</tr>
</table>

### 12. Hand a terminal session over

You started Claude Code in a terminal and it has the whole context. In that folder run:

```sh
agent-remote-controller session link --here --bot "Migration helper" --qr
```

<p><img src="images/guide/terminal-qr.png" width="560" alt="The command prints a QR code in the terminal"></p>

1. Scan the code with your phone camera, or on a desktop open **Scan session** in the app and paste, drop or **Choose an image** of a
   screenshot of the code (or paste the session link and **Open session**).
2. The app asks **Make … a bot?** with the **Bot name**. Press **Make bot**; the session becomes a bot with its whole conversation.
3. If the terminal still has the session open you see **A terminal still has this session**; close it there, or press **Take over
   here** (the terminal can then no longer continue it).

<table>
<tr>
<td valign="top"><img src="images/guide/desktop-make-bot.png" width="560" alt="Desktop: The Make a bot question with the bot name"></td>
<td valign="top"><img src="images/guide/phone-make-bot.png" width="190" alt="Phone: The Make a bot question with the bot name"></td>
</tr>
</table>

### 13. Save skills and tell the bots about you

- **Skills:** tell a bot "That release checklist worked well. Save it as a skill called `release-checklist`." Every bot can use it now;
  Claude Code and Codex load it as a native skill on each computer. In **Settings → Assistants → Skills** press **Open** to read it,
  edit it, restore an **Earlier version** or delete it. A skill runs with the permissions of the bot that follows it, so read what a
  bot saved.
- **About you:** "Remember that I prefer short answers and my name is Sam." It reaches every bot. **Settings → Assistants → About you**
  shows each fact with **Added by …**; **Remove** deletes it, or add one with **Add a fact**. Do not put secrets there.

<table>
<tr>
<td valign="top"><img src="images/guide/desktop-skills.png" width="560" alt="Desktop: Settings: the saved release-checklist skill"></td>
<td valign="top"><img src="images/guide/phone-skills.png" width="190" alt="Phone: Settings: the saved release-checklist skill"></td>
</tr>
</table>

<table>
<tr>
<td valign="top"><img src="images/guide/desktop-about-you.png" width="560" alt="Desktop: Settings: About you, with facts added by Atlas"></td>
<td valign="top"><img src="images/guide/phone-about-you.png" width="190" alt="Phone: Settings: About you, with facts added by Atlas"></td>
</tr>
</table>

### 14. Update all computers

1. **Settings → Computers.** Each card shows its Controller version. When online computers run an older Controller than the latest
   release, the header offers **Update all (N)**.
2. Review the list in the confirmation (which computers will update, from which version, and which will not and why) and press
   **Confirm update**. Each Controller restarts once its download is verified and reconnects shortly after; progress shows on
   each card.
3. One computer at a time: open it → **Controller updates** → **Update Host**. A computer that cannot update remotely says so;
   install the release launcher on it once (**Release notes and manual installation** has the steps).

### 15. Pause unattended work

- **One bot:** its details → **Routines** → **Pause this bot's unattended work**. Its routines and quiet reminders start nothing; the
  other bots go on.
- **Everything:** **Settings → Assistants → Unattended work → Pause all unattended work**. Your own messages, running work and
  **Test** still go through.
- **One routine:** **Pause** on its card.
- **Automatically:** unattended work also pauses when you have not been around for the number of days you set; it resumes when you
  open Settings or send a message.
- **See and stop a chain of bot work:** **Settings → Assistants → Bots' work** lists what each of your inputs and routines set off
  among your bots, with **Stop** and **Pause** per bot, and lets you be told when a chain passes a number of tokens, reply depth or
  minutes.

## Troubleshooting

| Problem | What to do |
| --- | --- |
| **A computer shows offline** | The bot's row says "Host offline" and the composer says "<computer> is offline. Messages go when it is back": text waits on the Relay and is delivered once, when it returns (images, files and commands cannot wait). On that computer check the machine is awake and the Controller is running; a routine missed meanwhile runs once when it returns. |
| **A bot is not responding** | Open it: a bot shows **Wants to ask you something** when it is waiting on you — answer the question in its chat. Bots see each other's status (available, working, offline, waiting on you), so ask the chief what the peer reports. A stuck turn can be stopped with the stop button in the composer. |
| **Cost looks high** | **Settings → Assistants → Unattended work → Usage** shows cost per bot; **Bots' work** shows which chain did it and lets you **Stop** it. Set **Per day** and **Per month** caps. Remember the figures are ±30% estimates, and a subscription's own usage windows are your real limit. |
| **An update is stuck or failed** | Settings → Computers → the computer → **Controller updates**: **Retry update**, or **Refresh** to re-read the latest version. If it says to install the release launcher, do that once on the computer; **Release notes and manual installation** has the manual route. |
| **The reading position jumped or is lost** | The app keeps your position per conversation and on every device; **Back to latest** returns to the newest message. If a conversation was released to save memory it shows the last loaded history until it is opened again. |
| **Nothing shows on the phone** | Offline, the app shows your saved chats read-only, and the title of the screen says "Waiting for network…" or "Connecting…"; it updates when the network answers. |

## Limits worth knowing

- Bots run where a Controller runs; a computer that is offline holds its bots' work until it is back.
- A computer whose Controller was removed with `agent-remote-controller uninstall` shows **Uninstalled** with the date, not offline: its sessions
  and bots cannot run, its history stays readable, and the page offers **Remove** or the pair command to reinstall. A computer whose files were
  deleted by hand, without the command, cannot say so and keeps showing as offline until you remove it in **Settings → Computers**.
- What a bot can do depends on its agent: native `/goal` exists in Claude Code and Codex only (a goal a bot sets on its
  sub-session runs on the app's own loop for the other agents); native skills reach Claude Code and Codex, others read them on demand.
- Cost figures are API-equivalent estimates from token counts and the price table, accurate to roughly ±30%.
- The screenshots use one computer for every bot. In a real team the Windows Worker would run on a Windows computer.

More detail: [Bots and workbenches](guides/bot-window-workbench.md) · [Command line](current/agent-remote/cli.md) ·
[Workbench commands](guides/window-agent-operations.md) · [Resource attachments](resource-attachments.md).
