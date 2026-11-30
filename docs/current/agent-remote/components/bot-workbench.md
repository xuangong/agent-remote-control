# Bot workbench
Module: `agent-remote-lab/src/features/windows/bot-workbench.ts` (the projection), `bot-workbench-binding.ts` (bind, unbind, create, open), `bot-workbench-teams.ts` (the model from the Teams), `workbench-expansion.ts`; the page: `app/useBotWorkbench.ts`, `app/views/derivedWorkbenchTiles.tsx`, `BotWorkbenchBody.tsx`, `WorkbenchHeader.tsx`, `WorkbenchLedger.tsx`, `WorkbenchOverview.tsx`, `WorkbenchPhone.tsx`, the tile header `conversation/assistant/TileHeader.tsx`, the rail `kernel/SessionDock.tsx` (`FoldedBotCard`), `BotWorkbenchProvider.tsx`; `kernel/team-roster-store.ts`. Design: `docs/superpowers/specs/2026-11-28-bot-workbench-design.md`.

| Clauses | Gaps when written | Closed by a test | Not tested, with the reason |
|---:|---:|---:|---:|
| 16 | 0 | 16 | 0 |

## Purpose
- B1. A Window is a free workbench (any sessions, arranged freely) or a bot workbench: a free workbench bound to one bot that also shows the bot's work. The only stored fact of the binding is a tag on the main tile, `feature { kind: 'bot', id }` with a managed binding; nothing else about it is stored.

## Inputs and outputs
- B2. The binding is the first primary view tagged for a bot; a second tagged view is an ordinary one. (Tests: `bot-workbench.test.ts`; the contract fixture `window-bot-workbench.v1.json` through the protocol, Relay store and page.)
- B3. The tiles are a pure function of the Window, the bot's main session (its inbox seat, else the tile's binding), the Teams and this device's expanded set. A session is one tile: a stored tile wins over a derived one and carries its state. (Tests: `bot-workbench.test.ts`, `bot-workbench-teams.test.ts`.)

## States and transitions
- B4. Derived tiles stand in the order needs you, working, idle, oldest start first, after the stored tiles; all folded until the person expands one; nothing expands itself. Ended sub-sessions fold into one Ended group (the last 10); the person's own sides carry the mark and do not count toward the bot's limit. (Tests: `bot-workbench.test.ts`; `bot-workbench.spec.ts`.)
- B5. A sub-session starting or ending never writes the Window; only a person's act does (keeping a tile, adding, binding, unbinding, opening a native subagent from a derived tile). (Tests: `useBotWorkbench.test.tsx`; `bot-workbench.spec.ts`; `e17-bot-workbench.e2e.ts`, which compares the Window's revision.)
- B6. A tile the person is using (selected) is held: it keeps its slot when the others reorder, an ended held tile stays marked ended until the person leaves it, and the rail does not move it on screen. (Tests: `bot-workbench.test.ts` hold rule; `bot-workbench.spec.ts`, which measures the tile's position; mutation checked by removing the rule.)
- B7. Bind tags the tile that shows the bot's main session (or adds one) and puts it first, keeping every other view; unbind removes the tag and keeps the main tile, the stored tiles and the derived tiles the person had expanded. Opening a bot's workbench finds the one this device used last, else creates `wb-<botId>` (a taken id gets a random one), shown in Window mode only. Bind and unbind are offered in the desktop toolbar's menu and, on a phone, in the options of the Window panel. (Tests: `bot-workbench-binding.test.ts`, `useWindowWorkspace.bot.test.tsx`, `BotWorkbenchSheets.test.tsx`, `WindowToolbar.test.tsx`, `WindowWorkspaces.test.tsx`; `e17`, bind and unbind.)
- B8. The Answers group lists the bot's open answer sessions; a row opens one as a read-only tile. Ended tiles are read-only. (Tests: `bot-workbench.test.ts`, `useBotWorkbench.test.tsx`, `bot-workbench.spec.ts`.)

## Limits
- B9. Derived tiles are not stored, so they do not count toward the 64 views of a Window. The device keeps at most 64 expanded ids and 300 last-read Teams. (Tests: `workbench-expansion.test.ts`, `team-roster-store.test.ts`.)

## Errors and refusals
- B10. An unknown list is drawn as reserved space, never as an empty-state sentence: the model is not loaded until the Teams are, and the ledger draws nothing until its board is known. A bot that no longer exists leaves a workbench with the main tile and no derived tiles. (Tests: `bot-workbench.test.ts`, `WorkbenchLedger.test.tsx`.)

## Guarantees
- B11. The header names the bot, what needs the person, its chief and staff (each opens that bot's workbench) and "Open in chat"; the ledger beside the rail links an item's owner to its tile (a staff bot's to its workbench). (Tests: `WorkbenchHeader.test.tsx`, `WorkbenchLedger.test.tsx`, `bot-workbench-teams.test.ts` owner target; `e17`, ledger.)
- B12. On a phone the workbench is a list screen: a large title with Open in chat, one segmented control (Sessions, Ledger), and under Sessions a row per piece of work (avatar, name, one status line, a chevron) in groups headed with their count (main conversation, Needs you, Working, Idle, Added by you, Staff), the Answers and Ended groups as folded disclosures; Ledger is the other segment. A row pushes its conversation full screen and Back returns to the list. The navigation above it holds a filled Sessions button and the Track and Groups capsules, each with its word; the layout control and the session title are not shown on the list. (Tests: `WorkbenchOverview.test.tsx`, `phone-bot-workbench.spec.ts`, `workbench-tiles.spec.ts` phone list, `shortcut-placement.test.tsx`; `e17` phone flow in Chromium and WebKit.)
- B13. The sub-sessions, inboxes and answer sessions last read are kept on the device (inside the recovery records the cache setting clears), so the workbench draws at launch before the Relay answers. (Tests: `team-roster-store.test.ts`.)
- B14. A conversation of a tile keeps its reading position and draft as any conversation does (per session), and only the visible mode holds its composer. A tile folded and expanded again on a desktop, and a conversation popped back to the list and pushed again on a phone, show the same message at the same offset (within 2 px), with or without reduced motion: a group regains its width at once (`transition-property: none` on `.lab-primary-group`), because the reduced-motion rule makes every transition last a frame and a conversation mounting in that frame lost its place. (Test: `bot-workbench-reading.spec.ts`, Chromium and WebKit, desktop and phone.) The live check on a real Claude Code bot did not measure this; the edge swipe is the navigation stack's N12, device only.
- B15. A tile's header is four parts in one row: the assistant's avatar, its name (one ellipsised line, which opens the details), one status chip (Needs you, Working, Failed, Host offline, Ended or Idle in a word, with the sentence as its tooltip; the session's goal in its place while nothing more urgent is going on) and one ⋯ menu. The session's title is a line under them, and nothing stands above the header. A derived tile of a workbench has the same header; Keep this tile is an item of its menu, never a bar above it. The fold control of a tile shows only while the pointer or focus is in the tile. At tile widths of 280, 360 and 520 px nothing of the header leaves the tile. (Tests: `TileHeader.test.tsx`, `workbench-tiles.spec.ts` desktop tiles, `bot-workbench.spec.ts`, `assistant-view.spec.ts`.)
- B16. A collapsed tile is a 48 px rail holding its avatar and a badge (the dot of a state that asks for something, or the count of a fold of rows such as Ended), named in its tooltip; a click expands it. (Tests: `SessionDock.groups.test.tsx`, `workbench-tiles.spec.ts` rail, `bot-workbench.spec.ts`.)
- B17. A bot workbench has one header row: the group's title, state chip and actions share the window toolbar, never a second header beneath it; a state chip shows whole (Goal done). The main conversation's row is titled by its bot, with the session title beneath, and the Track control shows no count while it tracks nothing. (Tests: `WorkbenchOverview.test.tsx`, `workbench-tiles.spec.ts`, `session-stars.spec.ts`.)

| Clause | Test(s) that prove it |
|---|---|
| B1, B2 | `bot-workbench.test.ts`, `window-groups.test.ts`, `window-workspaces.test.ts` (fixture) |
| B3 | `bot-workbench.test.ts`, `bot-workbench-teams.test.ts` |
| B4 | `bot-workbench.test.ts`, `bot-workbench.spec.ts` |
| B5 | `useBotWorkbench.test.tsx`, `bot-workbench.spec.ts`, `e17-bot-workbench.e2e.ts` |
| B6 | `bot-workbench.test.ts`, `bot-workbench.spec.ts` |
| B7 | `bot-workbench-binding.test.ts`, `useWindowWorkspace.bot.test.tsx`, `BotWorkbenchSheets.test.tsx`, `WindowToolbar.test.tsx`, `WindowWorkspaces.test.tsx` (the phone panel's options), `e17` |
| B8 | `bot-workbench.test.ts`, `useBotWorkbench.test.tsx`, `bot-workbench.spec.ts` |
| B9 | `workbench-expansion.test.ts`, `team-roster-store.test.ts` |
| B10 | `bot-workbench.test.ts`, `WorkbenchLedger.test.tsx` |
| B11 | `WorkbenchHeader.test.tsx`, `WorkbenchLedger.test.tsx`, `bot-workbench-teams.test.ts`, `e17` |
| B12 | `WorkbenchOverview.test.tsx`, `phone-bot-workbench.spec.ts`, `workbench-tiles.spec.ts`, `e17` |
| B13 | `team-roster-store.test.ts` |
| B14 | `bot-workbench-reading.spec.ts` (reading position); draft and composer: live check only |
| B15 | `TileHeader.test.tsx`, `workbench-tiles.spec.ts`, `bot-workbench.spec.ts`, `assistant-view.spec.ts` |
| B16 | `SessionDock.groups.test.tsx`, `workbench-tiles.spec.ts`, `bot-workbench.spec.ts` |
| B17 | `WorkbenchOverview.test.tsx`, `workbench-tiles.spec.ts`, `session-stars.spec.ts` |
