import { HOST_ACTION_HISTORY_LIMIT, isHostActionHistory, type HostActionEntry, type HostMaintenanceAction } from '@orchardworks/agent-remote-protocol';

/**
 * Action history: the small per-Host record of the maintenance actions, newest first, kept in one file in the state directory.
 *
 * Contract.
 * - `record` adds an entry, keeps the newest `HOST_ACTION_HISTORY_LIMIT`, saves the file and writes one line to the Controller log; the line and the entry carry
 *   the action, the outcome and a one-line summary and nothing else. A summary is one line of at most 300 characters.
 * - `settleRestarts` marks every restart still `accepted` as `completed` once the Controller is running again; it is called once at start.
 * - A missing, unreadable or non-public file is an empty history: only the public entry shape is ever read back.
 *
 * Ports: read, write, now, id, log. Mutable state: the entries, loaded once.
 */
export interface ActionHistoryPorts {
  read(): Promise<string | undefined>;
  write(text: string): Promise<void>;
  now(): number;
  id(): string;
  log(line: string): void;
}

export type ActionDraft = { action: HostMaintenanceAction; outcome: HostActionEntry['outcome']; summary: string };

export function createActionHistory(ports: ActionHistoryPorts) {
  let loaded: Promise<HostActionEntry[]> | undefined;
  let queue: Promise<unknown> = Promise.resolve();
  const load = () => loaded ??= (async () => {
    try { const value = JSON.parse(await ports.read() ?? 'null'); return isHostActionHistory(value) ? [...value.entries] : []; } catch { return []; }
  })();
  const oneLine = (summary: string) => summary.replace(/\s+/g, ' ').trim().slice(0, 300);
  /** Changes are applied one after another, so two actions never write over each other. */
  const serial = <T>(work: () => Promise<T>): Promise<T> => { const next = queue.then(work, work); queue = next.catch(() => undefined); return next; };
  const save = async (entries: HostActionEntry[]) => { await ports.write(JSON.stringify({ entries })); };
  const log = (entry: HostActionEntry) => { try { ports.log(JSON.stringify({ event: 'host_maintenance', action: entry.action, outcome: entry.outcome, summary: entry.summary, timestamp: new Date(entry.at).toISOString() })); } catch { /* A log that fails does not undo an action. */ } };
  return {
    record: (draft: ActionDraft): Promise<HostActionEntry> => serial(async () => {
      const entries = await load();
      const entry: HostActionEntry = { id: ports.id(), action: draft.action, at: ports.now(), outcome: draft.outcome, summary: oneLine(draft.summary) };
      entries.unshift(entry);
      entries.length = Math.min(entries.length, HOST_ACTION_HISTORY_LIMIT);
      await save(entries); log(entry);
      return entry;
    }),
    update: (id: string, patch: Partial<Pick<HostActionEntry, 'outcome' | 'summary'>>): Promise<void> => serial(async () => {
      const entries = await load(); const entry = entries.find(item => item.id === id);
      if (!entry) return;
      if (patch.outcome) entry.outcome = patch.outcome;
      if (patch.summary !== undefined) entry.summary = oneLine(patch.summary);
      await save(entries); log(entry);
    }),
    list: async (): Promise<{ entries: HostActionEntry[] }> => ({ entries: [...await load()] }),
    settleRestarts: (version: string | undefined): Promise<void> => serial(async () => {
      const entries = await load(); let changed = false;
      for (const entry of entries) if (entry.action === 'restart' && entry.outcome === 'accepted') {
        entry.outcome = 'completed'; entry.summary = oneLine(`Restarted; back online${version ? ` as ${version}` : ''}.`); changed = true; log(entry);
      }
      if (changed) await save(entries);
    }),
  };
}
