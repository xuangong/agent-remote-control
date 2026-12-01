# A computer's page
Module: `packages/agent-remote-lab/src/features/settings/HostPage.tsx` (the page and its tabs), `ComputerSettings.tsx` (the list, the address and the kept scroll), `settings-groups.ts` (`computerTabs`), `kernel/computer-place.ts` and `kernel/destinations.ts` (the address), `features/computers/` (`HostStatusCards.tsx`, `HostEnvironmentCard.tsx`, `HostProviders.tsx`, `use-host-report.ts`, `host-report.ts`, `host-figures.tsx`, `HostPairing.tsx`); on the Controller side `environment.ts` and `host-status.ts`; tests named in the table.

| Clauses | Gaps when written | Closed by a test | Not tested, with the reason |
|---:|---:|---:|---:|
| 14 | 14 | 14 | 0 |

## Purpose
- P1. Everything the website shows or lets the owner change about one computer is on that computer's page, in Settings > Computers. Another place keeps at most a one-line status of the computer and a link to its page. A setting that is not about one computer (pairing a new one, the pairing-key history, the price list) is not on the page.
- P2. A computer's page has four tabs, and a recipient (a computer shared with the reader) has the first three. Each setting has one tab:
  - **Overview**: the online state, the session counts, one card per CPU, memory and disk (a meter and the time of its sample), the Controller's heaviest processes and the runtime environment.
  - **Coding agents**: each agent's state, switch, version and program, and smart reading.
  - **Connections**: the VS Code tunnel, the previews, and an owner's security (replace the credential, stop work).
  - **Maintenance** (owner only): the Controller's version and update, the Codex daemon, and disconnecting or removing the computer.

## Inputs and outputs
- P3. The header stays in view while the tab scrolls: Back, the computer's name, its state, system and Controller version, and the tabs (a segmented control on every width, so a phone has no second pattern). Tabs that do not fit side by side sit two to a row, and that taller header then scrolls away with the page instead of covering a third of a phone's screen. An uninstalled computer has no tabs: the Uninstalled notice, how to reinstall and Remove (see Uninstalled Host in the page).
- P4. The address says which computer and tab are open (`computer`, `computerTab`; Overview is the default and is not written), so a reload or a shared link lands on the same page. A name that is not a computer of the reader shows the list.
- P5. The runtime environment is label and value rows: operating system and its full version, architecture, processor, Node.js, shell, how long the machine has been up and when the Controller started, then a "Detection details" disclosure (system release, WSL and container, browsers, shells, VS Code, when it was detected). A shared recipient sees none of the machine figures, the uptime and start time included: the Relay removes them.
- P6. Where Controller and page came apart, a field is simply missing: a Controller that does not report the processor, the Node version or the uptime shows no such row, and nothing is guessed.

## States and transitions
- P7. Opening a computer is a history entry and Back returns to the list; choosing a tab replaces the entry. The page and each tab keep their own scroll position across Back, Forward and a change of tab, and the list keeps its own.
- P8. While the computer is online the page reads its status every five seconds, only while visible, and keeps the last figures when a read fails.
- P9. While the computer is offline the page shows the last report this device recorded, under a warning Notice: "Offline. Showing the last report from `<time>`. Updates when it reports again." `<time>` is the newest of the recorded status and the recorded coding agents. Each recorded value says so ("Recorded `<time>`" in place of "Sampled `<time>`"), nothing can be changed, and no request is made to the offline computer. With nothing recorded the Notice says this device has no earlier report, and the runtime environment still shows what the Relay keeps.
- P10. Which source is shown is decided per device, and the two sources are not merged:
  - The **Relay** proxies the status live from the Controller and keeps only the runtime environment of an offline computer (its OS, processor and detection facts). It never keeps CPU, memory, disk, processes or the coding agents' settings.
  - The **client** records, per device, the last status and the last coding-agent settings it read from an online computer (`conversationLocalStorage`, key `agent-remote-host-report:<host id>`, each part with the time it was read). Another device that never saw the computer online has nothing recorded. A recorded part that is not a report is dropped, a newer sample is never replaced by an older one that arrived late, and removing the computer forgets its record.

## Errors and refusals
- P11. A recipient is not offered Maintenance, the credential, stopping work or disconnecting, whatever the address says: an unavailable tab falls back to Overview.

## Guarantees
- P12. A chosen program applies at the next scan without restarting the Controller, and the page never says "applies after restart" (see Provider discovery, E9). The Controller reports the same registration to the page throughout.
- P13. The picker of sessions' Hosts (and any list of computers) shows the selected computer as one line (system, shell, browsers) and a "Computer settings" link to its page; it carries no detection details, no environment note and no setting.
- P14. The page is built from the design kit (`Card`, `Disclosure`, `Notice`, `SegmentedControl`, `Toggle`, `Badge`, `Dialog`) and tokens; the raw-control allowlist did not grow, and a Settings body still holds only sections.

## Inventory: what was about one computer outside its page (2026-12-01)
| Where | What | Now |
|---|---|---|
| Computers list (`HostOverview`) | CPU, memory and disk meters and the heaviest processes of every computer | Moved to Overview of the page. The list keeps one line per computer: its system, Controller and sessions |
| Session panels' Host picker (`HostPairing`) | The runtime environment tags and the detection details disclosure, and the owner/shared note | Replaced by one line and the "Computer settings" link, which opens the page |
| Computer page (single scroll) | Coding agents, smart reading, tunnel, previews, security, updates, Codex daemon and disconnecting in one long page | One setting per tab |
| Computer page | Provider switches as checkboxes with a path line and an inline picker; "applies after restart" | Switch, badge and notice from the kit, "Actual path" disclosure and a dialog picker; no restart line |
| Session notice and bot details (uninstalled) | Link "Open Computers settings" | Stays: a link to the list, not a setting |
| Computers list | Update all (the fleet), "Pair a computer", pairing-key history | Stay: they are about many computers or a new one, not one |
| Bot details Setup, session settings | The Host a bot or session runs on | Stay: a one-line fact of the bot or session, the link is the computer's name |

## Gaps closed and tests added
- The Controller now reports the processor model, the full OS version, the Node version, the machine uptime and the Controller's start time, and applies a chosen program without a restart.
- `host-report.test.ts` and its implementation, and `HostPage.test.tsx` and its modules, were written together: those tests were not seen failing before the code existed (`HostPage.test.tsx` failed only on its imports).

| Clause | Test(s) that prove it |
|---|---|
| P1 | `settings-groups.test.ts` > "gives a computer four tabs, each setting exactly one home on them, and shows its owner what only an owner changes"; `HostOverview.test.tsx` > "shows each Host as one line of status: its system, its Controller and its sessions, and no machine figures"; `HostPairing.test.tsx` > "shows the selected Host as one line and opens its page, where its environment and settings live" |
| P2 | `HostPage.test.tsx` > "shows an owner four tabs and a recipient three, under the computer's name, state and Controller version", "keeps each setting on one tab: agents and smart reading, connections and security, maintenance and disconnecting"; `settings-structure.test.tsx` > "a computer page holds only sections too, on its <tab> tab" |
| P3 | `HostPage.test.tsx` > "reports a chosen tab and shows only that tab's settings", "shows an uninstalled computer without tabs"; `ComputerSettings.uninstalled.test.tsx`; component spec `computer-page.spec.ts` > "the header stays in view while a tab scrolls, as long as the tabs fit beside each other" |
| P4 | `computer-place.test.ts` (all); `ComputerSettings.test.tsx` > "keeps the computer and its tab in the address, and Back leaves the page for the list", "opens straight onto the computer and tab the address names, and shows the list when it names none that exists" |
| P5 | `HostPage.test.tsx` > "shows on Overview the sessions, a card with a meter and its sample time for CPU, memory and each disk, the heaviest processes and the runtime environment", "shows a recipient the sessions only"; `environment.test.ts` and `host-status.test.ts` (Controller), `host-environment.test.ts` and `host-status.test.ts` (protocol) |
| P6 | `environment.test.ts` > "reports the full OS version, the processor model and the Node version, cleaned, and leaves them out when the probe has none"; protocol `host-status.test.ts` > "accepts the machine uptime and the Controller start time, and a status without them from an older Controller"; `HostPage.test.tsx` > "says an offline computer has no earlier report on this device when there is none" |
| P7 | `ComputerSettings.test.tsx` > "leads with how many computers are online and opens a computer as a page that Back leaves"; component spec `computers-scroll.spec.ts` |
| P8 | `HostOverview.test.tsx` > "refreshes every five seconds only while visible and keeps the last figures when a read fails" (the same `useHostStatuses`) |
| P9 | `HostPage.test.tsx` > "shows an offline computer's last report from this device, says when it is from and marks each value as recorded", "dates the offline notice by the newest recorded report, the status or the coding agents", "says an offline computer has no earlier report on this device when there is none"; `HostProviders.test.tsx` > "records the settings it reads, and shows the recorded ones with no switch to change while the computer is offline" |
| P10 | `host-report.test.ts` (all); `HostOverview.test.tsx` > "records each status it reads on this device, so the computer's page can show it while offline"; the Relay proxying the status live and showing a recipient session counts only: `broker.test.ts` > "asks only a Controller that serves Host status, and tells pages which Hosts do", "shows a Host's status to its owner in full and to people it is shared with as session counts only" |
| P11 | `HostPage.test.tsx` > "does not offer a recipient Maintenance, rotating or disconnecting"; `ComputerSettings.test.tsx` > "shows a computer shared with the reader no smart reading, Controller update, keys or revoke" |
| P12 | `provider-discovery.test.ts` > "starts a provider that is already running on the chosen executable at the next scan, without a restart or a restart notice"; `provider-swap.test.ts` (all); `HostProviders.test.tsx` (no restart line) |
| P13 | `HostPairing.test.tsx` > "shows the selected Host as one line and opens its page, where its environment and settings live"; `hosts-words.zh.test.tsx` > "says a Host's environment and picker in the reader's words" |
| P14 | `raw-controls.test.ts`, `style-literals.test.ts`, `settings-structure.test.tsx`; visual baselines `settings-computer-page` in `visual-surfaces.spec.ts` |
