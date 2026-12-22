# Upgrading a Codex worker with existing usage

Install the compatible Relay before a reporting Controller. A 0.3.63 Relay rejects reports with an ID. A compatible Relay can read older reports but cannot distinguish retries of ID-less reports. Use the protected Controller on both legs of a rollback. Do not open the worker with an older writer during reconciliation.

## What happens automatically

New workers record the newly created session in the same seat file as their binding. Existing verified counters and the pending report FIFO survive restart. A legacy seat without a baseline or a seat reporting a regressing cumulative counter waits before starting more delegated work. Its Controller holds the terminal reports and keeps queued messages at the Relay. It reports a blocker to the owner when that seat supports notices and logs the affected seat locally. Other seats continue. A check retries after 30 seconds during normal Team polling. Protect the original session and leave its history, goal, worktree and receipts intact.

The Codex adapter reads the matching thread's rollout without resuming a session. It requires a stable, complete history of terminal IDs with nondecreasing session counters and an unambiguous split of input, cached reads, cache writes and output. Unreadable or changing files, files larger than 32 MiB, forks, compaction, unfinished turns and resets cannot establish a baseline. Previously saved native report identities, after the outgoing FIFO drains, can prove the acknowledged prefix. Pending reports must match the remaining native turns in order. A verified baseline and the newly calculated outgoing FIFO are saved together before any delivery. A late old terminal with the same identity adds nothing.

## Recovering an answer after an upgrade

A restarting Controller checks an ordinary Codex assignment before resuming it. A stable rollout ending in a completed turn with one matching input and a final answer can restore the result even when the earlier Controller kept no terminal report. The original installation, thread and started assignment must match at the Relay. A changed assignment, a pending new delivery, a missing receipt, conflicting inputs, a fork or an incomplete history cannot establish completion. Goals, routine runs, worktree patches and known background work keep their existing settlement rules.

The Controller saves the recovered report before transmission and retries its original ID on a lost reply. A verified prefix permits one normal charge for the increase. Otherwise the result goes out without usage and the worker retains **pendingUsageId**. The Relay receipt for this result proves delivery only. Keep the worker isolated until independent records prove the charge for that exact terminal. A person chain has no unattended charge. Never fill in an unattended increment for it or use a previous chain total to force a match. When the evidence format cannot prove the charge, leave the hold in place.

Deploy the Relay with support for `sub_turn_end.recovery` first. Keep a compatible Controller and Relay during rollback while recovered reports or usage checks are outstanding. Older Controllers cannot read a queued report with the recovery field and do not enforce the pending usage ID.

## When the old writer did not keep identities

0.3.63 kept no receipt linking each native terminal to the two ledgers. Native counters alone cannot prove that accounting succeeded. Never construct evidence by copying native totals into ledger fields. If the ledger changes are not independently attributable, keep the seat on hold. Do not estimate from the account total, send a probe turn, recreate the worker, clear its state or alter historical usage.

A trusted operator can supply verified accounting history using a separate **usage-reconciliation.json** in the configured Team state directory (normally **teams-v1**, beside **seats.json**). Keep this file under Controller-state permissions outside the worker workspace. Use a reviewed copy and atomic replacement. It is a trusted local input. The Controller does not write this file or authenticate external accounting records.

1. Match the Controller installation, Relay Host, Team, worker member, provider and native session in that order. Check the same cutoff for the native history, accepted terminal reports and both saved ledgers. Include all earlier terminals, in order, through the last confirmed charge.
2. For each turn, obtain the native cumulative total and parts from its terminal token count. Input excludes cached reads and writes. Output includes reasoning once. Independently verify that this turn's chain and unattended token increments match the native increase. Check the model, pricing, time zone and budget against the source records. An aggregate or a single ledger does not suffice.
3. Use the following synthetic format. For the example, the next native total of 1801 must add 567. Supply no entry for a pending, unconfirmed turn. Do not include message text or credentials.

```json
{
  "version": 1,
  "seats": [{
    "binding": ["installation", "host", "team", "worker", "codex", "session"],
    "turns": [{
      "id": "native-turn-a",
      "tokens": 1234,
      "parts": {"input": 900, "cachedInput": 100, "cacheCreation": 200, "output": 34},
      "chainTokens": 1234,
      "unattendedTokens": 1234
    }]
  }]
}
```

A counter reset needs the original, continuous history to be restored or independently reconciled. A broken saved counter needs a verified backup. An unsupported or unverified history stays isolated. There is no automatic correction of historical charges. The check gates Team work and does not prevent a person from accessing the native transcript directly.

## Reproduce with synthetic data

Use separate source checkouts of the protected forward and recovery branches with workspace dependencies installed. From each repository root, set ARC_ACCOUNTING_PEER to the absolute path of the other checkout and run the following in order. With the variable set, the rollback case restarts the same temporary seat file under the peer's TeamRuntime and then returns to the first one. The Relay is an in-memory test broker. This checks state compatibility and does not exercise a deployed transport.

```sh
(cd packages/agent-controller && timeout 30 ../../node_modules/.bin/vitest run --maxWorkers=1 --testTimeout=3500 src/legacy-turn-usage.test.ts)
(cd packages/agent-provider-codex && timeout 30 ../../node_modules/.bin/vitest run --maxWorkers=1 --testTimeout=3500 src/terminal-counters.test.ts)
```

## Main-session routines and replies

A routine in its own worker reports through `sub_turn_end`. A routine run directly by the bot and a turn its result wakes in the bot's main session use `chain_turn`. A person's own message to a standing bot counts in its person chain only. Ordinary chats without a bot or answering role do not use this queue.

A reporting Controller keeps `chain-reports.json` and a possible newer `chain-reports.next` in the private Team state directory. Preserve both across upgrades. A terminal with a native ID has one identity per provider and native session. A provider without IDs gets retry protection only for the already queued report. Only the first pending report of each session is sent. The Controller holds subsequent Team deliveries to that session until its receipt is settled. Direct chat uses a separate path. An unresolved native baseline retries after 30 seconds. Check the Controller warning, storage and connection when a queue stays pending.

On first observation after attachment, a Codex session total needs the named native terminal and its immediate predecessor, or proof of the first turn. The adapter can use two complete adjacent turns in a stable 32 MiB tail. It refuses a truncated first turn, rollback or ambiguous pair. A compaction inside a turn is usable only when its thread and turn IDs match and the cumulative usage components agree before the marker, in its usage record and in the next token count. A marker between turns still invalidates the pair. This narrower observation never serves as a worker's historical receipt. Recover original evidence before retrying. Never invent a replacement total or clear the queue.

The Relay commits the Host and session cursor, chain usage, unattended budget when applicable, routine outcome and release of the session's unattended chain together. Do not restore either side independently to an older checkpoint. A gap, conflicting receipt or stale sender needs a consistent backup and independent reconciliation. A disk failure before any local durable write or a terminal never observed by the Controller cannot be recovered by transport retries.

Install a compatible Relay first. Older Controllers send reports without receipts and cannot guarantee deduplication. A 0.3.63 Relay rejects new receipts. Keep both protected versions during fallback. Retain the complete Relay snapshot including `chainReceipts`, both ledgers and Teams. After switching, verify queue drain, one completed routine and matching per-turn deltas before resuming unattended starts. New receipts do not repair historical errors.

For synthetic cross-version tests set ARC_ACCOUNTING_PEER as above and run from each checkout.

```sh
(cd packages/agent-controller && timeout 30 ../../node_modules/.bin/vitest run --maxWorkers=1 --testTimeout=3500 src/chain-reports.test.ts)
(cd packages/agent-relay-core && timeout 35 ../../node_modules/.bin/vitest run --maxWorkers=1 --testTimeout=3500 src/routines.test.ts)
```
