# Assistant groups in the Chats sidebar
Module: `agent-remote-lab/src/kernel/assistant-groups.ts` (the rules: order, `planMove`, `planDelete`, `placeGroup`, `teamMove`), `kernel/roster-device.ts` (what the device keeps), `features/chats/BotRoster.tsx`, `roster-drag.ts` (dragging), `useGroupActions.tsx`, `GroupSheets.tsx`, `NewBotSheet.tsx`; the Relay: `agent-relay-core/src/window-workspaces.ts` (`transfer`, `setBotChief`) and `bot-store.ts` (`teamMembers`). Groups themselves are Window groups (`docs/current/agent-remote/window-groups.md`).

| Clauses | Gaps when written | Closed by a test | Not tested, with the reason |
|---:|---:|---:|---:|
| 17 | 0 | 16 | 1 |

## Purpose
- G1. A group is a Window group: Chats and Window mode list the same groups in the same order, the default group ("Ungrouped") last. An assistant in no group of its own sits in the default group. Chats is the one list of contacts and groups, as in an ordinary chat app, and manages them; there is no second page for the same list, and nothing here adds a second way to store a group. The old address of the Assistants page (`?page=assistants`) opens Chats. (Tests: `assistant-groups.test.ts`, `sidebar-groups.spec.ts`, `assistant-groups.spec.ts`.)

## Inputs and outputs
- G2. The Chats header has one + menu, New assistant and New group, and on a phone an Edit button. A group made in the sidebar shows there while it is empty, with a line saying where to drop an assistant. (Tests: `BotWorkspace.test.tsx`, `sidebar-groups.spec.ts`.)
- G3. Each group heading folds its group (`aria-expanded`, the count of its assistants shown while folded) and has the group menu: New assistant here, Add assistants, Rename, Mute, Notifications, Move up, Move down, Hide in Window mode (Show in Window mode when it is hidden there), Hide in Chats, Delete. Which groups are folded, and the name this device gives the default group, are kept on this device per Relay and never sent to it. The default group's menu is Rename alone. (Tests: `roster-device.test.ts`, `sidebar-groups.spec.ts`.)
- G4. Move to group ends with New group…, which names a group and moves the assistant into it in one step. (Tests: `sidebar-groups.spec.ts`.)
- G5. New assistant has a Group field. It starts on Ungrouped, or on the group the sheet was opened from (that group's menu, or Chats focused on that group). The assistant is created in the chosen group (a view and its details added in one change), not created in the default group and moved. The sheet's note says it starts in the group chosen. (Tests: `BotSheets.test.tsx`, `dialogs.spec.ts`.)

## States and transitions
- G6. A mouse drags an assistant from its row onto a group to move it there, and a group heading between two groups to reorder them, with pointer events: the target is drawn (a ring round the group, or a line where the group lands) without moving any row, a ghost names what is dragged, Escape drops the drag, the click that ends a drag opens nothing, a drop where the thing already is changes nothing, and a group never lands below the default group. Under reduced motion the drop is drawn without a transition. The menus (Move to group, Move up and Move down) stay the keyboard's way. (Tests: `roster-drag.test.ts`, `assistant-groups.test.ts`, `sidebar-groups.spec.ts`.)
- G7. On a phone Edit shows a handle at the end of each row and of each group heading, in space the row keeps for it, so entering Edit moves no row vertically and keeps the scroll position; a drag works through the handle only (`touch-action: none` there, so the list still scrolls everywhere else); a tap opens nothing while editing; Done hides the handles. A long press is still the context menu, and the edge swipe back still works afterwards. (Tests: `sidebar-groups.spec.ts`.)

## Guarantees
- G8. A chief and the bots it recruited, at any depth, are always in the same group. The Relay enforces it: moving a chief by `transfer` moves its whole team in the same change, and the groups of the request keep one receipt. (Tests: `window-teams.test.ts`, `window-teams.transport.test.ts`.)
- G9. Making a bot staff of a chief in another group moves it, with its own team, into the chief's group, and removes the group that leaves empty; a chief on the bot's own team (or the bot itself) is refused with `chief_cycle`. (Tests: `window-teams.test.ts`.)
- G10. In the page, a move of any member of a team is the move of its top chief: `planMove` plans the team, gives each member a view id the target does not have yet, and returns the place of the assistant that was asked about so an open conversation follows it. The drag and Move to group name it ("moves Atlas's team (3)") and the notice after it says so. (Tests: `assistant-groups.test.ts`, `sidebar-groups.spec.ts`.)

- G15. A Hidden section closes the list of Chats: the groups and the assistants Chats leaves out (a hidden group once, its assistants not repeated; a hidden assistant of a shown group with that group's name beside it, and "Resting" when it rests), each with a menu whose first item is Show in Chats, and a hidden assistant's menu also holds its usual items. It is collapsed by default, holds no rows while collapsed (so the list above it is the only place a row of Chats is found), is absent when nothing is hidden, and its open or closed state is kept on this device per Relay like a group's fold; a workbench that hides nothing makes no second roster projection for it (`App.render-budget.test.tsx`). A group heading shows the unread dot while the group is folded, and its muted mark always. (Tests: `hidden-in-chats.test.ts`, `roster-device.test.ts`, `BotRoster.test.tsx`, `useGroupActions.test.tsx`, `hidden-in-chats.spec.ts`.)
- G16. Where a group shows is a choice in its heading menu, Window mode and Chats, and a group is always visible in at least one of them: the item that would leave it nowhere is disabled. Showing a group in Chats that has no Chats section adds the section first, in one change. The Assistants page, its rail item and its phone tab do not exist: the tab bar is Chats, Windows and Me, and `?page=assistants` (or any link that named the page, with or without `section`) opens Chats focused on that group with no error. (Tests: `group-appearance.test.ts`, `useGroupActions.test.tsx`, `destinations.test.ts`, `workbench-mode.test.ts`, `TabBar.test.tsx`, `NavigationRail.test.tsx`, `hidden-in-chats.spec.ts`, `navigation.spec.ts`.)

- G17. A native subagent of a bot is never a bot. Opened from its bot's conversation in Chats it is saved as a view attached to that bot, bound with its parent session, and listed nested under the bot's row, indented, collapsible, each with a "Subagent" tag, a glyph in place of an avatar and its state (working, waiting for you, done, failed); a staff bot keeps its avatar and its role tag, so the two never look alike. A subagent row cannot be dragged (it moves with its bot, as a Side does) and has a dismiss button; opening it shows its conversation, where the person may send messages and answer approvals as its own declared capabilities allow, and a subagent whose capabilities take no input says so in the composer ("Send it messages from its parent conversation"). The Relay enforces the rule: a view of a session the broker recorded as a child carries that parent whatever the client wrote, so it is not counted, listed by `list_bots` or messaged as a bot. Subagents an earlier build saved as assistants are listed under Hidden (name and parent assistant) and, only after confirmation, turned back into subagents of that assistant or removed when it is gone. (Tests: `window-workspaces.test.ts`, `gateway-relay.test.ts`, `assistants.test.ts`, `bot-roster.test.ts`, `subagent-open.test.ts`, `subagent-cleanup.test.ts`, `BotRoster.test.tsx`, `StraySubagents.test.tsx`, `App.bot-mode.test.tsx`, `subagent-rows.spec.ts`, `e28-subagents.e2e.ts`.)

## Limits
- G11. A group of 64 views is full: a move that would pass it is refused before anything is sent. (Tests: `assistant-groups.test.ts`.)

## Errors and refusals
- G12. Moving one staff bot on its own, which only a client that does not plan teams can ask, is refused by the Relay with `team_member_moves_with_chief` and a message naming the bot and its chief; neither group changes. (Tests: `window-teams.test.ts`, `window-teams.transport.test.ts`.)
- G13. A group with assistants is deleted only after a confirmation that says they move to Ungrouped; a team moves together, a Team or Support member (which cannot move) refuses the deletion, an empty group goes at once, and the default group can be renamed but never deleted. (Tests: `assistant-groups.test.ts`, `sidebar-groups.spec.ts`.)
- G14. A drag of a finger from the screen edge into the roster, and a real iPhone's rubber-banding while a handle is held, are the installed app's own and are not reproduced by the component tier, which drives the same pointer events. (Not tested: a real iPhone; checked by hand on the owner's installed app.)

| Clause | Test(s) that prove it |
|---|---|
| G1 | `assistant-groups.test.ts`, `assistant-groups.spec.ts` |
| G2 | `BotWorkspace.test.tsx`, `sidebar-groups.spec.ts` |
| G3 | `roster-device.test.ts`, `sidebar-groups.spec.ts` |
| G4 | `sidebar-groups.spec.ts` |
| G5 | `BotSheets.test.tsx`, `dialogs.spec.ts` |
| G6 | `roster-drag.test.ts`, `assistant-groups.test.ts`, `sidebar-groups.spec.ts` |
| G7 | `sidebar-groups.spec.ts` |
| G8 | `window-teams.test.ts`, `window-teams.transport.test.ts` |
| G9 | `window-teams.test.ts` |
| G10 | `assistant-groups.test.ts`, `sidebar-groups.spec.ts` |
| G11 | `assistant-groups.test.ts` |
| G12 | `window-teams.test.ts`, `window-teams.transport.test.ts` |
| G13 | `assistant-groups.test.ts`, `sidebar-groups.spec.ts` |
| G14 | not tested |
| G15 | `hidden-in-chats.test.ts`, `roster-device.test.ts`, `BotRoster.test.tsx`, `useGroupActions.test.tsx`, `hidden-in-chats.spec.ts`, `App.render-budget.test.tsx` |
| G17 | `window-workspaces.test.ts`, `gateway-relay.test.ts`, `assistants.test.ts`, `bot-roster.test.ts`, `subagent-open.test.ts`, `subagent-cleanup.test.ts`, `BotRoster.test.tsx`, `StraySubagents.test.tsx`, `App.bot-mode.test.tsx`, `subagent-rows.spec.ts`, `e28-subagents.e2e.ts` |
| G16 | `group-appearance.test.ts`, `useGroupActions.test.tsx`, `destinations.test.ts`, `workbench-mode.test.ts`, `TabBar.test.tsx`, `hidden-in-chats.spec.ts`, `navigation.spec.ts` |
