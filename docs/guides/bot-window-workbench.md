# Bots and workbenches

The workbench has two modes over the same work:
- **Window mode** arranges conversations side by side, as layouts you keep.
- **Bot mode** lists your agents like a chat app and shows one conversation at a time.

Switch with **View → Bot mode** or **Window mode**, ⌥⌘2 and ⌥⌘1 (Ctrl+Alt+2 and Ctrl+Alt+1 elsewhere), or the command palette (⌘K).

## Bots, work sessions and workbenches

A **bot** is a named agent session with a mission and memory; you talk to its **main session**. A bot can recruit **staff**: bots for lasting jobs that show as "Staff of …" under their **chief**. For heavy or long work a bot opens **sub-sessions** (also called work sessions): separate agent sessions it sends more work to, reads, sets goals on and ends. A sub-session is not a bot, but you can open it and talk to it. A bot's **ledger** lists what it handed to which sub-session or bot. [The guide](../guide.md#the-ideas-in-one-page) describes these ideas in full.

A **Window** is a saved arrangement of conversations, shown as a **workbench**:

- A **free workbench** holds any sessions, arranged as you like.
- A **bot workbench** shows one bot: its main conversation, its sub-sessions as tiles (idle ones folded) and its ledger. Open it from a bot's ⋯ menu with **Open workbench**, or create one with **New workbench → A bot's workbench**. **Bind to a bot…** and **Unbind** switch a workbench between the two kinds; the tiles you see stay.

Bots can live on different Hosts; each bot's Info names its Host and provider. Each session appears once in Bot mode, in the first group that holds it, even when several Windows show it. A group appears in both modes until you hide it from one of them (**Hide in Bot mode** in the Window list or the group's ⋯ menu); it stays visible in at least one.

**+ New bot** creates a bot in a group of its own. The group is named after the session and follows its title once it has one.

## Window mode

A Window shows its group's conversations as cards side by side on a grey canvas, as wide as you make them; a folded card is slim, with its picture, name and role.

- **The sidebar** lists your Windows and, under **In this Window**, each bot: its name, role and label, then **Open**, **Folded** or **Asleep**, with **Working**, **Needs you** or **Failed** when it has one.
- **The toolbar** names the Window and what it holds. View options sits at its start.
- **Opening a Window** shows its selected conversation first.

## Working with a bot

Each bot has a ⋯ menu above its conversation. On a desktop, right-click its row, or press Shift+F10 or the context menu key. The menu offers:

- **Info**: Host, provider, model, and the providers before a handoff.
- **Label…**: add a short label.
- **Sleep**
- **Hide in Bot mode**: the bot stays a pane in Window mode.
- **Remove from group…**: asks first, and names what closes with the bot.

In a bot's conversation, **/handoff** continues the bot on another provider of its Host. The bot keeps its place and its earlier conversation, which stays readable above a quiet divider.

In Window mode, opening another session from a bot's pane opens it **beside** the bot: through the sidebar, Favorites, Track or a new session.

## Folding, sleep and what stays live

- **Folding.** × on a bot's pane folds it into a slim card that stays in its group. × on the card removes the bot from the group, after asking.
- **Sleep.** A sleeping bot is dimmed and its conversation is released until it wakes. Opening it wakes it on every device. On a phone, Window panes do not fold, so a sleeping bot shows an **Asleep** bar with **Wake** instead.
- **Live conversations.** Each device keeps live the conversations on screen and the four it used most recently. Any other one is released 20 seconds after it leaves the screen, and shows its last loaded history until it is opened again. A conversation with input still on its way is never released.

## Replies, unread and drafts

Bot rows work like a chat list:
- Each row shows its bot's latest reply and when it came.
- A **dot** marks a reply you have not seen. It never shows a count.
- A bot at work shows typing dots.
- Read positions follow you: a reply read on one device is read on all of them. After a handoff, a row goes on with the bot's latest reply until the new session answers.
- A **draft** follows you to every device, and its row shows *Draft* until you send it.

## When a Host is offline

A bot whose Host is offline keeps its conversation readable. If that Host's Controller is 0.2.82 or newer, the composer offers **Send when ⟨Host⟩ is back**:
- The message waits on the Relay and shows as an outgoing message marked *Waiting for ⟨Host⟩* on every device.
- **Cancel** on any device removes it everywhere.
- When the Host returns, its Controller delivers the message once.
- A failed delivery stays visible with **Send again**.

Bot mode learns at once that a Host left or came back, from the same channel that carries replies.

## On a phone

Bot mode is a list, then a chat. **‹ Bots** returns to the list where you left it. Window mode shows one view at a time; switch views from the Window list.

## Limits

- **Notifications.** None arrive without an open page, unless you turned on notifications on that device.
- **Previews.** A bot that has not been opened since its Controller started keeping replies (0.2.81) shows no preview until it replies or is opened.
- **Rolling back the Worker.** Once the Relay stores sleep, read positions, drafts or outbox messages, Worker versions from before those stages cannot read it. Fix forward.

The Lab performance notes describe the budgets that keep the workbench quick as it grows ([stage 6](../../packages/agent-remote-lab/performance/README.md#bot-and-window-workbench-stage-6)) and the hour-long soak that checks it stays so ([stage 7](../../packages/agent-remote-lab/performance/README.md#bot-and-window-workbench-stage-7)).
