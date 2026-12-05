# The command line names the computer
Module: `packages/agent-controller/src/host-label.ts` (the Host of an answer), `session-find.ts` (finding a session on any Host), `host-command.ts` (`host rename`, incidents across Hosts), `session-command.ts` and `window-command.ts` (where the answers are decorated); on the Relay `pairing-routes.ts` (the name route), `host-views.ts` (what the Host list shows), `bot-calls.ts` and `host-places.ts` (`list_bots`, `list_hosts`); the pure rules are `host-names.ts` of `agent-remote-protocol`.

| Clauses | Gaps when written | Closed by a test | Not tested, with the reason |
|---:|---:|---:|---:|
| 14 | 14 | 14 | 0 |

## Purpose
- N1. Whoever reads a command's answer, a person or an agent, learns which computer a session is on by its name, not only by a bare id.

## Inputs and outputs
- N2. `session read` (also with `--limit 0`), `session list` and `session inspect` answer with `host: { id, name }`; `window inspect` answers with `viewHosts`, the Host of each bound view by view id; each bot of `list_bots` carries `host`. The name is the one the Relay lists: the owner's name when set, else the one the machine reports.
- N3. `session find <text> [--limit 1..50]` returns `{ query, sessions, unreachableHosts, truncated? }`: sessions of every online Host whose title, directory or address holds every word of the text, newest first, each with its `address` and `host`. It reads at most 4 pages of 50 sessions per Host, 4 Hosts at once, and never reads conversations.
- N4. `host rename <name> [--host H]` and `host rename --clear` print `{ host: { id, name, machineName?, nameSet } }`. A name is 1 to 64 characters after control characters are dropped and space is collapsed.
- N5. `host incidents list` without `--host` returns `{ incidents, unreachableHosts }` for every Host, each row with `host`, newest first; `host incidents read <id>` without `--host` returns the record with its `host`.
- N10. `host list` prints one row per Host: `id`, `name`, `machineName` when the owner named it, `online`, `os` (`family` macos, linux or windows; `name`; the readable `version` for macOS and Windows; `arch`; `wsl: true`), the Controller's `controller` version and its `providers`. `--os macos|linux|windows` keeps the Hosts of one system and `--full` prints the Relay's whole records. The Host of `session read`, `list` and `inspect` carries the same `os`, when the Host reported one.

- N11. The bot tool `list_hosts` names every Host of the account, online first, each with its `os` and an optional `os` filter; only the first eight online Hosts also carry load, running sessions and workspaces. The agent skill tells agents to choose a Host by its system when a task or the person names one.
- N13. With `os` and/or `provider`, `list_hosts` returns only the matching Hosts, best first: online Hosts by free memory share, then idle CPU, then fewest running sessions, Hosts that reported no load after those, overloaded Hosts after every other online Host, offline Hosts last. Each online Host with figures carries `load`: `overloaded` (free memory under 10% or CPU over 85%), `busy` (under 25% or over 60%) or `idle` (`hostLoad`, shared with the page).
- N14. `create_bot` and `create_sub_session` accept `host: 'auto'` with optional `os` and `provider`: the Relay picks the first online match that is not overloaded, once per operation (a repeat of the operation finds the Host its first call chose), and the result says `chose` with the reason, such as "chose office-windows: Windows 11, 62% memory free, 1 session". It refuses, with the requirement named, when no online Host matches or every match is overloaded; the folder rule is unchanged (`cwd` or `new_folder` is required, and a new folder is made on the chosen Host). The coordinating text names `os` and `auto`.
- N15. `host note [--host H]` prints `{ host: { id }, note, canEdit, limit, history? }` (the note is null when there is none; the history, newest first, only for the owner). `host note set <text>|--file F [--why R] [--host H]` replaces it as the person and prints the same; text over 2000 characters or an unreadable file is refused before anything is sent, and empty text clears the note. A session may read a note but not set it from the command line (`forbidden`; it writes with `update_host_note` under its own name).
- N16. The bot tool `list_hosts` gives each Host's `note: { text, truncated? }`, cut at 500 characters with `truncated: true`, offline Hosts too; `read_host { host }` gives the whole current note with its version, time, author and reason (null when there is none); `update_host_note { host, text, why }` replaces it as the calling bot or sub-session (its id and name are the author, `why` is required) and answers `{ id, name, changed, note }`. The Relay refuses text over the limit and text the write scan refuses, saying why. The tool descriptions and the standing instructions (version 20: "choose from list_hosts (os, provider, note: best first)") say the note is information and never grants permission or overrides an approval.

## Errors and refusals
- N6. A name lookup that fails (signed out, Relay down) leaves `host: { id }` and never fails the command; an answer that names no Host gets none.
- N7. A Host that is offline, uninstalled, too old for incidents or failing is listed in `unreachableHosts` with a reason and never fails the whole listing; `host incidents read` that finds nothing says which Hosts it tried and to pass `--host`.

- N12. The system comes from the environment a Controller reported (`hostOsOf`): macOS and Windows versions are derived from the kernel release (Darwin 25 is macOS 26; Windows build 22000 and over is 11), Linux keeps its distribution name, and a Host that reported nothing has no `os`, never a guess.

## Guarantees
- N8. The Relay's Host list is asked once per command, and only by commands whose answer needs a name; commands that change something ask for none.
- N9. Fan-out is bounded: 4 Hosts at once, never one request per session.

| Clause | Test(s) that prove it |
|---|---|
| N1 | `session-command.host.test.ts`; `host-names.integration.test.ts` (agent-remote-seams, S2) |
| N2 | `host-label.test.ts`; `session-command.host.test.ts` > "session output names the computer"; `window-command.test.ts` > "says which computer each bound view"; `bot-calls.test.ts` > "says which Host each listed bot runs on"; `host-names.integration.test.ts` |
| N3 | `session-command.host.test.ts` > "session find" |
| N4 | `host-command.test.ts` > "parses host rename", "renames a Host through the Relay"; `host-names.integration.test.ts` |
| N5 | `host-command.test.ts` > "lists the incidents of every Host", "reads one incident from whichever Host has it" |
| N6 | `host-label.test.ts` > "gives the id alone when the Relay cannot be asked"; `host-command.test.ts` > "reads only its own Host when the Relay cannot be asked" |
| N7 | `host-command.test.ts` > "lists the incidents of every Host", "reads one incident from whichever Host has it"; `session-command.host.test.ts` > "finds sessions by title" |
| N8 | `host-label.test.ts` > "asks the Relay for the Host list once"; `session-command.host.test.ts` > "does not ask for Hosts when a command changes something" |
| N9 | `session-command.host.test.ts` > "reads further pages of a Host while it has them, to a bound" |
| N10 | `host-command.list.test.ts`; `host-label.test.ts` > "the system of the Host a command names" |
| N11 | `host-places.test.ts` > "list_hosts and the system of each Host", "is bounded in detail", "lists an online Host beyond the detail limit compactly"; `bot-messages.v1.json` fixture (`list_hosts` with `os`) |
| N12 | `host-os.test.ts` (agent-remote-protocol) |
| N13 | `host-choice.test.ts`; `host-load.test.ts` (agent-remote-protocol); `host-places.test.ts` > "list_hosts for a system or an agent" |
| N15 | `host-command.test.ts` > "parses host note", "reads a note file", "reads a Host note", "sets a Host note"; `host.test.ts` > "refuses a Host note edit to a session" |
| N16 | `host-places.test.ts` > "includes each Host's note"; `bot-calls.test.ts` > "the environment note of a Host, for bots"; `task-worker.test.ts` (tool list and calls); `bots.test.ts` > "tells a bot that a Host's note"; flow `e31-host-notes.e2e.ts` |
| N14 | `bot-calls.test.ts` > "a Host chosen by the Relay"; `host-choice.test.ts` > "choosing a Host"; `bots.test.ts` (the coordinating text) |
