# The command line names the computer
Module: `packages/agent-controller/src/host-label.ts` (the Host of an answer), `session-find.ts` (finding a session on any Host), `host-command.ts` (`host rename`, incidents across Hosts), `session-command.ts` and `window-command.ts` (where the answers are decorated); on the Relay `pairing-routes.ts` (the name route), `host-views.ts` (what the Host list shows), `bot-calls.ts` and `host-places.ts` (`list_bots`, `list_hosts`); the pure rules are `host-names.ts` of `agent-remote-protocol`.

| Clauses | Gaps when written | Closed by a test | Not tested, with the reason |
|---:|---:|---:|---:|
| 12 | 12 | 12 | 0 |

## Purpose
- N1. Whoever reads a command's answer, a person or an agent, learns which computer a session is on by its name, not only by a bare id.

## Inputs and outputs
- N2. `session read` (also with `--limit 0`), `session list` and `session inspect` answer with `host: { id, name }`; `window inspect` answers with `viewHosts`, the Host of each bound view by view id; each bot of `list_bots` carries `host`. The name is the one the Relay lists: the owner's name when set, else the one the machine reports.
- N3. `session find <text> [--limit 1..50]` returns `{ query, sessions, unreachableHosts, truncated? }`: sessions of every online Host whose title, directory or address holds every word of the text, newest first, each with its `address` and `host`. It reads at most 4 pages of 50 sessions per Host, 4 Hosts at once, and never reads conversations.
- N4. `host rename <name> [--host H]` and `host rename --clear` print `{ host: { id, name, machineName?, nameSet } }`. A name is 1 to 64 characters after control characters are dropped and space is collapsed.
- N5. `host incidents list` without `--host` returns `{ incidents, unreachableHosts }` for every Host, each row with `host`, newest first; `host incidents read <id>` without `--host` returns the record with its `host`.
- N10. `host list` prints one row per Host: `id`, `name`, `machineName` when the owner named it, `online`, `os` (`family` macos, linux or windows; `name`; the readable `version` for macOS and Windows; `arch`; `wsl: true`), the Controller's `controller` version and its `providers`. `--os macos|linux|windows` keeps the Hosts of one system and `--full` prints the Relay's whole records. The Host of `session read`, `list` and `inspect` carries the same `os`, when the Host reported one.

- N11. The bot tool `list_hosts` names every Host of the account, online first, each with its `os` and an optional `os` filter; only the first eight online Hosts also carry load, running sessions and workspaces. The agent skill tells agents to choose a Host by its system when a task or the person names one.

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
