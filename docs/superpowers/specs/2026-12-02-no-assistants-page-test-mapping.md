# Test mapping: the Assistants page folds into Chats

The Assistants page (`AssistantDirectory`), its rail item and its phone tab are gone. Chats holds what only the page did: a
collapsed Hidden section at the foot of the list, each group's appearance in its heading menu, and the unread and muted marks
on group headings. Design clauses: `docs/current/agent-remote/components/assistant-groups.md` G1, G3, G15, G16.

## Old test to owner test

| Old test or step | Owner now | Notes |
|---|---|---|
| `AssistantDirectory.test.tsx` "lists every assistant by group in catalog order, marking the resting and the hidden" | `hidden-in-chats.test.ts`, `BotRoster.test.tsx`, `hidden-in-chats.spec.ts` | order and marks are the sidebar's; hidden and resting rows are the Hidden section's |
| "opens an assistant in Chats, and shows a hidden one there again first" | `useGroupActions.test.tsx` (`showAssistant`), `hidden-in-chats.spec.ts` | the change is made before the place opens |
| "shows a hidden assistant in Chats from its own button without leaving the directory" | `hidden-in-chats.spec.ts`, `BotWorkspace.test.tsx` | the Hidden section's Show in Chats |
| "gives each group its actions: hide in either mode, and show a group hidden in Chats there again" | `group-appearance.test.ts`, `useGroupActions.test.tsx`, `hidden-in-chats.spec.ts` | the last place cannot be hidden: `disabled` |
| "offers New assistant and says so for an empty directory" | `BotWorkspace.test.tsx`, `sidebar-groups.spec.ts` (G2) | the Chats header + menu; an empty group shows its drop hint |
| "speaks Chinese when the device does" | `hidden-in-chats.spec.ts` (Chinese), `assistant-groups.spec.ts` (zh) | |
| "marks a group that has an unread reply with a dot" | `BotRoster.test.tsx` | the dot shows while the group is folded; the muted mark always |
| `assistant-groups.spec.ts` "lists the same groups in the Assistants directory, with every group operation reachable" | the same spec, now driving the sidebar; `sidebar-groups.spec.ts` | same group order, New group, move, mute, delete |
| `navigation.spec.ts` directory step and `directory-*.png` | `navigation.spec.ts` Hidden section step | three tabs: Chats, Windows, Me |
| `assistant-inventory.spec.ts` W3 | same spec, on the focused chat group | |
| `?page=assistants` opens the directory | `workbench-mode.test.ts`, `destinations.test.ts`, `hidden-in-chats.spec.ts` | opens Chats, no error |
| `TabBar.test.tsx`, `NavigationRail.test.tsx` | same files, one entry fewer | |

## Mutation check

Each mutation was applied alone to the owner module, then the new unit files (hidden-in-chats, group-appearance, roster-device,
workbench-mode, destinations, useGroupActions, BotRoster, BotWorkspace, TabBar, NavigationRail) and the component specs
`hidden-in-chats`, `assistant-groups`, `navigation` (chromium-desktop) were run. Every mutation is caught.

| Mutation | Unit tests that fail | Component specs that fail |
|---|---|---|
| M1 appearance choices drop `disabled` (a group can leave its last place) | `group-appearance.test.ts`, `useGroupActions.test.tsx` | `hidden-in-chats.spec.ts` (hide in Chats keeps one place) |
| M2 the Hidden list repeats the assistants of a hidden group | `hidden-in-chats.test.ts`, `useGroupActions.test.tsx`, `BotWorkspace.test.tsx` | `hidden-in-chats.spec.ts` (3), `navigation.spec.ts` (4) |
| M3 the section renders rows while closed | `useGroupActions.test.tsx` | `hidden-in-chats.spec.ts` (2) |
| M4 the section renders with nothing hidden | `BotWorkspace.test.tsx`, `useGroupActions.test.tsx` | `hidden-in-chats.spec.ts` (show again, section goes) |
| M5 the group's unread dot shows while it is unfolded | `BotRoster.test.tsx` | none (the unit test owns it) |
| M6 the open state is not kept on the device | `roster-device.test.ts` | `hidden-in-chats.spec.ts` (restored after reload) |
| M7 the old Assistants address is not recognised | `workbench-mode.test.ts` | `hidden-in-chats.spec.ts` (old address) |
| M8 Chats is not focused on the group | none (focus and scroll are a layout rule) | `hidden-in-chats.spec.ts` (old address with a group) |
| M9 Show in Chats does nothing for an assistant | `useGroupActions.test.tsx` | `hidden-in-chats.spec.ts` (show again) |

Two rules are owned by one tier alone, by design: the unread dot while folded (M5) is a render rule of the roster and has a
unit test; the focus on a group (M8) needs a real scroller and has a component spec.

## Baselines

Six `visual-surfaces` baselines on darwin changed, each only by the tab bar losing the Assistants tab:
`workbench-phone-{light,dark}-en`, `workbench-bot-phone-{light,dark}-en`, `workbench-rails-phone-{light,dark}-en`.
