/**
 * Launch ledger: the session CLIs this Controller started, each by its own pid and the start time the process table gives it, kept in the Controller's
 * state so the next run can end exactly those a killed run left behind.
 *
 * Contract.
 * - R1 An entry is `{ pid, started, launch }`: the CLI's pid, its start time as the process table reads it (milliseconds), and the run that started it.
 *   `parseLedger` keeps only well-formed entries of a well-formed file and gives none for anything else.
 * - R2 `planEarlierRun` names a process only when an entry of another run has its pid and exactly its start time: that process is the CLI that run
 *   started, and nothing else. A pid whose start time differs (the pid was reused) or is unknown, an entry of this run, and a process no entry names
 *   are never chosen, whatever its parent, its name or its environment: a tool a session started (a `nohup` gate, a local runner) inherits the
 *   CLI's environment, so an inherited variable never selects a process.
 * - R3 `ledgerAfter` is what the file holds next: this run's CLIs that still run with the start time first seen for them, and the entries of an
 *   earlier run whose process could not be ended (still matching), so a later run tries again; everything else is dropped.
 *
 * Pure: the process table, the file's content and the time are the caller's.
 */
export interface LedgerEntry { pid: number; started: number; launch: string }

const validEntry = (value: unknown): value is LedgerEntry => {
  const entry = value as Partial<LedgerEntry> | null;
  return !!entry && Number.isSafeInteger(entry.pid) && entry.pid! > 1 && Number.isSafeInteger(entry.started) && entry.started! > 0
    && typeof entry.launch === 'string' && /^[a-z0-9.-]{1,40}$/.test(entry.launch);
};

export function parseLedger(text: string | undefined): LedgerEntry[] {
  if (!text) return [];
  try {
    const value = JSON.parse(text) as { entries?: unknown };
    return Array.isArray(value?.entries) ? value.entries.filter(validEntry).map(({ pid, started, launch }) => ({ pid, started, launch })) : [];
  } catch { return []; }
}

export function formatLedger(entries: readonly LedgerEntry[]): string { return `${JSON.stringify({ version: 1, entries }, null, 1)}\n`; }

/** R2: the pids of the CLIs an earlier run recorded that still run as the same processes. */
export function planEarlierRun(entries: readonly LedgerEntry[], started: ReadonlyMap<number, number>, launch: string): number[] {
  return entries.filter(entry => entry.launch !== launch && started.get(entry.pid) === entry.started).map(entry => entry.pid);
}

/** R3: this run's running CLIs, and an earlier run's that are still the recorded process because ending them failed. */
export function ledgerAfter(input: { earlier: readonly LedgerEntry[]; unended: ReadonlySet<number>; mine: ReadonlyMap<number, number>; started: ReadonlyMap<number, number>; launch: string }): LedgerEntry[] {
  const kept = input.earlier.filter(entry => entry.launch !== input.launch && input.unended.has(entry.pid) && input.started.get(entry.pid) === entry.started);
  const mine = [...input.mine].filter(([pid, started]) => input.started.get(pid) === started && !kept.some(entry => entry.pid === pid))
    .map(([pid, started]) => ({ pid, started, launch: input.launch }));
  return [...kept, ...mine];
}
