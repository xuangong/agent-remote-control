# Uninstalled Host in the page
Module: `agent-client/src/presentation/host-uninstalled.ts` (the one rule: which words a Host's state gets), the Computers card (`agent-remote-lab/src/features/settings/ComputerSettings.tsx`), the session notice (`conversation/UninstalledHostNotice.tsx`) and composer block (`session-presentation.ts`), the bot's conversation (the same notice) and the details Now tab (`conversation/assistant/AssistantDetails.tsx`), the page's one way out (`kernel/host-uninstallations.ts`, Settings > Computers); tests named in the table.

| Clauses | Gaps when written | Closed by a test | Not tested, with the reason |
|---:|---:|---:|---:|
| 8 | 8 | 8 | 0 |

## Purpose
- H1. "Offline" and "uninstalled" are different: offline comes back by itself; uninstalled does not until the person reinstalls the Controller on that computer or removes the computer. The page says which, wherever it speaks of a Host's state.

## Inputs and outputs
- H2. The Relay's Host list carries `uninstalled: true` and `uninstalledAt` for such a Host, and `online: false`. One function, `hostCondition(host)`, gives `online`, `offline` or `uninstalled` with the date; nothing else reads `uninstalledAt`.

## States and transitions
- H3. Settings, Computers: the card and the computer's page (which has no tabs) say "Uninstalled" with the date in a Badge. Its actions are Remove and how to reinstall (the pair command and where to get the key); it has no Update, no Stop work and no provider or tunnel controls.
- H4. A session on that Host: a Notice says the Controller was uninstalled on the date, that its sessions cannot run, and to reinstall it or remove the computer. The history the page already has stays readable; the composer is disabled with this reason, and it does not queue messages for the Host (the offline notice, which does, is not shown).
- H5. A bot whose main session is on that Host: the same Notice in its conversation and in the details Now tab, with only the existing actions: Remove the bot and Open Computers settings. No "move bot" action.
- H6. An offline Host keeps every message and behaviour it has today.

## Errors and refusals
- H7. Words come in en and zh from the message catalogue; the date uses the page's date formatting.

## Guarantees
- H8. The Notice, Badge and Button of the design kit carry the layout; no new component and no new style rule outside the kit's tokens.

| Clause | Test(s) that prove it |
|---|---|
| H1 | `host-condition.test.ts`; `assistant-status.test.ts` > "an assistant on an uninstalled Host" |
| H2 | `host-condition.test.ts` |
| H3 | `ComputerSettings.uninstalled.test.tsx`; `host-summary.test.ts`; component spec `uninstalled-host.spec.ts` > "the card says Uninstalled with the day" |
| H4 | `session-presentation.test.ts` > "an uninstalled Host"; component spec `uninstalled-host.spec.ts` > "a session on it shows the uninstalled notice" |
| H5 | `AssistantDetails.uninstalled.test.tsx`; component spec `uninstalled-host.spec.ts` > "a bot on it says so" |
| H6 | `session-presentation.test.ts` > "an uninstalled Host" (offline keeps its notice and enabled composer); `AssistantDetails.uninstalled.test.tsx` > "shows no notice for an offline machine"; `ComputerSettings.uninstalled.test.tsx` |
| H7 | `messages.test.ts` (en and zh keys equal); `host-condition.test.ts` (dates); the component spec in `zh-CN` |
| H8 | `node scripts/lint-style-literals.mjs`, `node scripts/lint-raw-controls.mjs` and the component spec |
