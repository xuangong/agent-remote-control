# Bot details panel: three tabs under a sticky header, built from the design kit
Module: `agent-remote-lab/src/conversation/assistant/*` (`AssistantDetails`, `AssistantCard`, `details-kit`, the section lists), hosted by `BotWorkspace` (panel beside the conversation), the tile panel and the phone sheet. Kit: [design-kit](design-kit.md). Audit: `docs/superpowers/reviews/2026-11-30-ui-design-audit.md` (phase 2). The routines list inside the Routines tab keeps its own component (`RoutinesList`).

| Clauses | Gaps when written | Closed by a test | Not tested, with the reason |
|---:|---:|---:|---:|
| 10 | 0 | 10 | 0 |

## Purpose
- D1. The details of an assistant are one component for the panel and the sheet: a sticky header (avatar, name, role, the card's one action and its menu) over three tabs, Now (board, sub-sessions, sessions, pages, files), Routines (the unattended-work switch and the routines) and Setup (process mode, mission, memory, chief, staff, primary mark, where it works, model and settings). A tab shows only when it has something; with one tab there is no tab control. (Tests: `AssistantDetails.test.tsx`, `bot-details-panel.spec.ts`.)

## Guarantees
- D2. The header stays in view while the sections scroll, under the host's 56 px "Details" bar, and shows a hairline once the column has scrolled. (Tests: `bot-details-panel.spec.ts`.)
- D3. Every section is a titled card (`SettingsSection`); rows sit on the card's edges and forms on its inset; no section lacks a heading and no bare text button remains (every button is the kit's). (Tests: `AssistantDetails.test.tsx`, `bot-details-panel.spec.ts`, `raw-controls.test.ts`.)
- D4. A list row (sessions, sub-sessions, staff, pages, files, work log) shows its name on one line and its state and time on the next; the name never gives way to the metadata, and a protocol-framed title reads as "Untitled session". A session of the handoff chain is a real link: a plain click opens it in place, a modified click follows the address. (Tests: `AssistantDetails.test.tsx`, `bot-details-panel.spec.ts`, `App.succession.*.test.tsx`.)
- D5. "Pause this bot's unattended work" is one switch row: its name and hint wrap beside a switch that never stacks, clips or shows a second label, at 280, 360 and 440 px and on a phone. (Tests: `BotPauseRow.test.tsx`, `bot-details-panel.spec.ts`.)
- D6. The mission and the chief are forms with a label, a hint and an inline save bar that is disabled until the value changed, offers Discard with a change and confirms "Saved"; the mission field grows to 8 rows and has no resize handle. (Tests: `AssistantDetails.test.tsx`, `bot-details-panel.spec.ts`.)
- D7. The primary mark is a switch row ("Primary assistant") that is disabled, with the reason, for a bot that reports to another bot; memory lists facts as rows with icon buttons and adds one from an input row. (Tests: `PagesAndPrimary.test.tsx`, `AssistantDetails.test.tsx`, `bot-details-panel.spec.ts`.)
- D9. Beside the mission sits one Personality line of at most 200 characters with its own save bar, which only the person writes; the Routines tab holds the Self-review card (see `bot-reflection.md`). (Tests: `bot-details-panel.spec.ts`.)
- D10. Wherever a conversation's details are, they say which computer it runs on: the Setup tab's "Runs on" row of a bot, the "Runs on" section of a subagent's and of a work session's details, and one "Runs on: <computer>" line in the ⋯ menu of a session's heading (Window tile). The line names the computer as the computers list does (two equal names carry the last four characters of the id), adds its system ("Mac mini · macOS 26", "Ubuntu (WSL)"), and the name is a link to that computer's page in Settings > Computers. A computer the account does not have shows the shortened id and no link. (Tests: `RunsOn.test.tsx`, `SubagentDetails.test.tsx`, `AssistantDetails.test.tsx`, `host-runs-on.spec.ts`.)

## Errors and refusals
- D8. A refused change (a sub-session stop, the primary mark, the pause switch, a board save) says so in a notice under its row or form and leaves the control usable. (Tests: `PagesAndPrimary.test.tsx`, `BotPauseRow.test.tsx`, `task-directory.test.tsx`, `BoardList.test.tsx`.)

| Clause | Test(s) that prove it |
|---|---|
| D1 | `AssistantDetails.test.tsx`, `bot-details-panel.spec.ts` |
| D2 | `bot-details-panel.spec.ts` |
| D3 | `AssistantDetails.test.tsx`, `bot-details-panel.spec.ts`, `raw-controls.test.ts` |
| D4 | `AssistantDetails.test.tsx`, `bot-details-panel.spec.ts`, `App.succession.*.test.tsx` |
| D5 | `BotPauseRow.test.tsx`, `bot-details-panel.spec.ts` |
| D6 | `AssistantDetails.test.tsx`, `bot-details-panel.spec.ts` |
| D7 | `PagesAndPrimary.test.tsx`, `AssistantDetails.test.tsx`, `bot-details-panel.spec.ts` |
| D8 | `PagesAndPrimary.test.tsx`, `BotPauseRow.test.tsx`, `task-directory.test.tsx`, `BoardList.test.tsx` |
| D9 | `bot-details-panel.spec.ts` |
| D10 | `RunsOn.test.tsx`, `SubagentDetails.test.tsx`, `AssistantDetails.test.tsx`, `host-runs-on.spec.ts` |
