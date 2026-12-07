import type { TrackedProcess } from './types.js';

/**
 * Tracked native processes: the processes this Controller started for its sessions and still records, found from the sessions it has bound.
 *
 * Contract. `trackedNativeProcesses(ports, hostId, { limit })` lists, for at most `limit` sessions (default 256; the Host gives the resident ones, so a released session never pushes a live process out of the list), each one whose provider reports a native process with a pid, as
 * `{ pid, providerId, nativeSessionId, address, title?, ageMs?, alive }`. The address is `<hostId>/<providerId>/<session>`, with `local` while the Host is unregistered.
 * - A pid appears once. A session whose facts cannot be read is left out, and so is a title that cannot be read.
 * - Only what the provider's own record says. A process this Controller did not start is never listed, so nothing here can name a foreign pid.
 *
 * Ports: bindings, facts, titles. Mutable state: none.
 */
export interface TrackedProcessPorts {
  bindings(): Array<{ providerId: string; nativeSessionId: string }>;
  facts(providerId: string, nativeSessionId: string): Promise<{ pid?: number; alive: boolean; ageMs?: number } | undefined>;
  /** Titles of a provider's sessions by native session id. */
  titles(providerId: string): Promise<Map<string, string>>;
}

const CONCURRENCY = 8;

export async function trackedNativeProcesses(ports: TrackedProcessPorts, hostId: string | undefined, options: { limit?: number } = {}): Promise<TrackedProcess[]> {
  const bindings = ports.bindings().slice(0, options.limit ?? 256);
  const found: Array<TrackedProcess | undefined> = new Array(bindings.length).fill(undefined);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, bindings.length) }, async () => {
    while (next < bindings.length) {
      const index = next++, binding = bindings[index]!;
      const facts = await ports.facts(binding.providerId, binding.nativeSessionId).catch(() => undefined);
      if (!facts || facts.pid === undefined) continue;
      found[index] = { pid: facts.pid, providerId: binding.providerId, nativeSessionId: binding.nativeSessionId, address: `${hostId ?? 'local'}/${binding.providerId}/${binding.nativeSessionId}`,
        ...(facts.ageMs === undefined ? {} : { ageMs: facts.ageMs }), alive: facts.alive };
    }
  }));
  const seen = new Set<number>(), result: TrackedProcess[] = [];
  for (const item of found) if (item && !seen.has(item.pid)) { seen.add(item.pid); result.push(item); }
  const providers = [...new Set(result.map(item => item.providerId))];
  const titles = new Map<string, Map<string, string>>();
  await Promise.all(providers.map(async providerId => { titles.set(providerId, await ports.titles(providerId).catch(() => new Map<string, string>())); }));
  return result.map(item => { const title = titles.get(item.providerId)?.get(item.nativeSessionId); return title ? { ...item, title } : item; });
}
