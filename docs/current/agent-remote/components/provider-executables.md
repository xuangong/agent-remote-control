# Provider discovery and the choice of executable
Module: `packages/agent-controller/src/provider-discovery.ts` (the scan, the saved choice and the `/remote/provider-executable` route), `provider-executables.ts` (candidates and the check of one path), `native-probe.ts` (the version check), `platform/executables/windows-path.ts` and `windows-native.ts` (Windows PATH and npm shims), the Relay route in `packages/agent-relay-core/src/controller-routes.ts`, and the page in `packages/agent-remote-lab/src/features/computers/HostProviders.tsx` and `HostProviderExecutable.tsx`; tests named in the table.

| Clauses | Gaps when written | Closed by a test | Not tested, with the reason |
|---:|---:|---:|---:|
| 16 | 16 | 15 | 1 |

## Purpose
- E1. A coding agent that is installed is found, and one that is not found says why in a stable code and the facts that fill a sentence (`reasonCode`, `reasonData`); the Host's own text stays for people who read the CLI. Nothing but PATH folder counts, versions, exit codes and seconds leaves the Host: never an environment value, a command line or program output.
- E2. The owner can choose, per Host and per coding agent, which program runs it, from the website, without restarting the Controller.

## Inputs and outputs
- E3. Reason codes: `not_found` (with `searched`, the number of PATH folders), `shim_entry_missing`, `version_too_old` (`found`, `minimum`), `version_check_failed` (`timeoutSeconds` or `exitCode`), `codex_daemon`, for a typed path `not_absolute` and `not_a_file`, and for Copilot's native runtime, which the Controller prepares in its state directory, `runtime_preparing` (the page says it is preparing) and `runtime_failed` (the page shows the Host's text: npm's error and when it tries again). They are additive fields of `HostProviderState`; an older page ignores them.
- E4. `HostProviderState.executable` says `source` (`setting`, `environment` or `automatic`), the `configuredPath`, the `path` and `version` of the registered program. Controllers from before the choice applied without a restart also sent `restartRequired`; the field stays in the schema, current Controllers never set it and the page ignores it. Precedence is: the website's choice, then the `AGENT_HOST_*` variable, then the first program found.
- E5. The route `/remote/provider-executable`: GET `?providerId=` lists candidates (PATH including the Windows registry PATH, then each known install folder; at most 16, probed four at a time with an 8 s deadline each), each with its version or reason code and `current` for the one in use; POST `{providerId, path | null, revision}` saves a path, or `null` for automatic.
- E6. The choice is kept in `provider-settings.json` of the Controller's state directory beside the disabled providers; the file is rejected, not partly read, when it is not a map of provider ids to non-empty path strings without control characters.
- E7. `agent-remote-controller host providers path <provider> <absolute-path|auto>` makes the same choice at the revision it just read; `host providers` shows the path in use.

## States and transitions
- E8. On Windows every scan reads the PATH again (the registry's machine then user `Path`, merged with the process PATH, variables expanded, duplicates dropped, the spelling of the key kept), so a program installed after the Controller started is found; the Controller rescans every 60 seconds. If the registry cannot be read, the process PATH is used.
- E9. A saved choice applies at the next scan, for a provider already running too: the Controller registers the provider again on the chosen program, closes the registration it replaced once no session runs on it and keeps it for a session that does. Nothing asks for a restart.
- E10. `--version` waits 15 seconds on Windows and 5 seconds elsewhere, and is run without a shell.

## Errors and refusals
- E11. A path is saved only after the Controller checked it: absolute, a file, a Windows `.cmd` shim that resolves to its npm entry, and a version at least the provider's minimum. A path that fails is refused 422 with `{error, code, data}` and the saved choice is unchanged; a stale `revision` is 409; an unknown provider or malformed body is 400.
- E12. A Relay that does not see the Host announce `providerExecutables` answers 409; a session caller of the CLI is refused 403 before anything is forwarded.

## Guarantees
- E13. Only the owner reaches the route; a shared user and a stranger get 403. Saving a choice needs a recent sign-in (403 `reauthentication_required`) or a valid [trusted browser proof](../../../account-owner-enrollment.md) redeemed for this selection. Listing candidates needs neither. The Controller never runs a shell, and a path with a control character is refused before the machine is touched.
- E14. The listing runs with the secrets of the Controller removed from its environment.

## Page
- E15. Settings, Computers, a computer, the Coding agents tab: each coding agent is a row with its state (a badge), a switch, the version it runs, why it is unavailable in the reader's words (en and zh, the Host's text when its facts do not fill a sentence), an "Actual path" disclosure with the program in use and who chose it, and a "Choose program" control only when the Host announced `providerExecutables` and is online. The picker is a dialog with Automatic, every candidate with its source, version or reason and an "In use" mark, and a typed path; a refusal is said in the reader's words and leaves the picker open, and a missing recent sign-in shows the sign-in notice. While the computer is offline the list is the last one this device recorded, marked as recorded, and nothing can be changed.
- E16. OpenCode shows no path or version and no reason code for a missing CLI: its registration does not report them.

| Clause | Test(s) that prove it |
|---|---|
| E1 | `provider-discovery.test.ts` > "says why a provider is unavailable, with a code and the numbers, and keeps every other error generic"; `native-probe.test.ts` > "reports a timeout with the seconds waited, and never the command line", "reports a non-zero exit with its code and none of the program output" |
| E2 | `provider-discovery.test.ts` > "checks a chosen executable on the Controller, saves it beside the disabled list, and uses it on the next scan without a restart"; `controller-on-relay.integration.test.ts` > "lists what the Host finds, refuses a program that cannot run, and starts the provider on the choice without a restart" |
| E3 | `host-providers.test.ts` > "carries a specific reason, the executable in use and the chosen executable on a provider state, all additive"; `provider-discovery.test.ts` > "keeps the Codex daemon reason as it is and marks it" |
| E4 | `provider-discovery.test.ts` > "shows which executable each provider runs and where that choice came from", "gives the provider the website choice before the environment variable, and the AGENT_REMOTE_CODEX_EXECUTABLE alias counts as environment" |
| E5 | `provider-discovery.test.ts` > "lists the candidates the Host can find, marking the one in use"; `provider-executables.test.ts` > "lists Windows candidates from the PATH and the known folders, each with its version or the reason it cannot be used", "probes a few at a time with a short deadline and never more than the limit", "reports a candidate that never answers as a failed check, not a failed listing" |
| E6 | `provider-discovery.test.ts` > "refuses a saved executables map that is not paths by provider", "removes the choice with null so the provider is found automatically again" |
| E7 | `host-command.test.ts` > "chooses an executable at the revision it read, and says why the Host refused one" |
| E8 | `provider-discovery.test.ts` > "on Windows each scan reads the registry PATH again, so a CLI installed after the Controller started is found", "keeps the spelling of the PATH variable and never adds a second one"; `windows-path.test.ts`. The 60 s rescan is the existing timer in `cli.ts`. |
| E9 | `provider-discovery.test.ts` > "starts a provider that is already running on the chosen executable at the next scan, without a restart or a restart notice", "closes the registration it replaced once no session runs on it, and keeps the old one for a running session" |
| E10 | `native-probe.test.ts` > "waits 15 seconds for a version on Windows and 5 seconds elsewhere", "runs the version check without a shell, hidden, with the platform timeout, and returns the version" |
| E11 | `provider-discovery.test.ts` > "refuses a choice that fails its check and leaves the saved setting and the provider as they were", "rejects stale revisions, unknown providers and malformed changes"; `provider-executables.test.ts` > "validates a typed path: absolute, a file, resolvable and new enough" |
| E12 | `controller-routes.test.ts` (the 409 without the capability); `host.test.ts` > "tells the Relay it answers executable choices, and refuses the choice to a session" |
| E13 | `e69-trusted-device.e2e.ts`, `gateway-trusted-devices.test.ts`, `controller-routes.test.ts`; `gateway-security.test.ts` (recent sign-in for the choice only); `controller-on-relay.integration.test.ts` (a stranger gets 403); `provider-executables.test.ts` > "refuses control characters in a typed path before touching the machine" |
| E14 | `provider-discovery.test.ts` > "does not run the candidate listing with the Controller's own secrets" |
| E15 | `HostProviders.test.tsx` (every test); `directory-client.test.ts` > "lists the executables of a coding agent and chooses one, and keeps the Host's refusal as a reason the page can translate"; component spec `provider-executables.spec.ts` |
| E16 | Not tested: it states a gap, not a behaviour; it closes when OpenCode's registration reports its program. |
