# Controller uninstall
Module: `agent-controller/src/uninstall.ts` (the plan and the run, over ports), `cli-uninstall.ts` (the command line, the real ports and the Relay notice), `agent-provider-codex/src/host-access.ts` (`findControllerCodexSkills`, which folders of the Codex home the Controller wrote), `agent-session-runtime/src/transport/remote-host-uplink-client.ts` (`uninstalling`); tests: `uninstall.test.ts`, `uninstall-command.test.ts`, `host-access-skills.test.ts`, `agent-relay-node/src/uninstall-notice.test.ts`.

| Clauses | Gaps when written | Closed by a test | Not tested, with the reason |
|---:|---:|---:|---:|
| 14 | 14 | 13 | 1 |

## Purpose
- U1. `agent-remote-controller uninstall [--keep-data] [--yes] [--bin-dir DIR] [--prefix DIR]` removes everything the installer and the Controller put on this computer, tells the Relay first that the computer was uninstalled so the website says so instead of "offline", and prints what it removed and what it left. It works on macOS, Linux and Windows.

## Inputs and outputs
- U2. The plan is computed before anything changes, from what exists: it lists the Relay notice, the Controller and the processes it owns, the autostart entry, the skill folders, the command shim, the managed runtime and the state directory, each with its exact paths, and what is kept. A location that does not exist is not listed as removed.
- U3. Locations come from the installer and the Controller: state directory (`AGENT_HOST_STATE_DIR`, default `~/.agent-remote-control/agent-host`), launchd plist, systemd unit or Windows Startup entry (from the login-startup service), the shim and the prefix (`packages/` and `native/`, where the installer wrote them), the bin directory (`--bin-dir`, `AGENT_CONTROLLER_BIN_DIR`, `~/.local/bin`; on Windows `<prefix>\bin`).
- U4. Without `--yes` the command prints the plan and asks on a terminal; with neither `--yes` nor a terminal it refuses (exit 2) and changes nothing.

## States and transitions
- U5. Order: stop the autostart entry and the Controller first (so nothing restarts it or holds its files), then the processes it owns, then tell the Relay, then remove the skills, the shim, the runtime and the state. A step that fails is reported and the later steps that depend on it are skipped: the state and the runtime stay when the Controller could not be stopped.
- U6. The Relay is told on a one-shot connection that registers with the saved device credential and sends `uninstalling` after the Controller is stopped, so it cannot replace the live connection of a running Controller or be undone by its reconnect. The command waits for `uninstall_recorded` (10 s). A Relay that cannot be reached, refuses the credential or predates the message gives a warning that the website shows the computer as offline, not uninstalled, until the person removes it there; the local removal continues.

## Limits
- U7. `--keep-data` keeps the state directory (credentials, pairing, history) and only turns autostart off; the Relay is still told. A later pair command with the kept state registers the same Host again and clears the mark.

## Errors and refusals
- U8. Only what the Controller wrote is removed. The shim is removed only when it carries the installer's marker and names this state directory or this prefix; the runtime only under a prefix that holds a `packages` or `native` directory the installer made, taken from `--prefix`, the running launcher or the shim (never a guessed default); the parent of the state directory or the prefix only when it is empty and named as the installer names it.
- U9. Skills: in the Codex home it removes `agent-remote` and the retired `agent-remote-sessions` when their SKILL.md starts with their own name, and every `arc-*` folder whose SKILL.md carries the library marker. A folder the person wrote is left and named. It never touches `~/.claude`, `~/.codex` sessions, configuration or logins: the Claude plugin lives in the state directory.
- U10. Processes are stopped only through what the Controller recorded: its daemon record and its own management stop, the OpenCode server owner it started (an external server is left and named), and on Windows the shared Codex manager it recorded. Never by name or pattern. The shared Codex daemon of macOS and Linux belongs to native Codex and its pid is not recorded by the Controller, so it is left running and the report says so.
- U11. A file the system will not delete (Windows keeps the running launcher's files) is reported as left with its path; the command exits 1 when anything it should have removed is left.

## Guarantees
- U12. Every removal goes through the file-system port and every stop through the process or service port, so the plan and the run are the same data: a test asserts the exact paths removed and kept per platform.
- U13. Nothing is removed outside the paths of the plan, and a dry run (the plan, with the answer no) changes nothing.
- U14. Not tested: the real launchd, systemd and Windows Startup calls and the real signals; the ports are injected in the unit tests, and the local check ran the command against a temporary home with injected directories.

| Clause | Test(s) that prove it |
|---|---|
| U1 | `uninstall-command.test.ts` > "runs the plan, tells the Relay and prints what it removed and left" |
| U2 | `uninstall.test.ts` > "lists only locations that exist" |
| U3 | `uninstall.test.ts` > "plans the macOS, Linux and Windows locations" |
| U4 | `uninstall-command.test.ts` > "refuses without --yes and without a terminal, and changes nothing", "asks on a terminal and stops on no" |
| U5 | `uninstall.test.ts` > "stops first and keeps the state when the Controller does not stop" |
| U6 | `uninstall.test.ts` > "warns and continues when the Relay cannot be told"; `agent-relay-node/src/uninstall-notice.test.ts`.> "the Relay records the Host as uninstalled over a real WebSocket" |
| U7 | `uninstall.test.ts` > "keeps the state directory with --keep-data" |
| U8 | `uninstall.test.ts` > "leaves a shim that is not ours", "takes the prefix only from the launcher, the option or the shim" |
| U9 | `host-access-skills.test.ts` > "finds only the folders the Controller wrote in the Codex home" |
| U10 | `uninstall.test.ts` > "stops only recorded processes and names what it left" |
| U11 | `uninstall.test.ts` > "reports a file it could not delete and exits 1" |
| U12 | `uninstall.test.ts` > "plans the macOS, Linux and Windows locations" |
| U13 | `uninstall.test.ts` > "changes nothing when the plan is not confirmed" |
| U14 | none |
