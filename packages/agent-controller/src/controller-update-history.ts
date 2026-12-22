import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isControllerVersion, type ControllerUpdateStatus } from '@orchardworks/agent-remote-protocol';
import { atomicPrivate } from './autostart-state.js';

/** Activation evidence is installation-local. Legacy entries retain their version but no ownership. */
export type Activation = { installationId: string; clean: boolean; dispatched: boolean };
type Entry = ControllerUpdateStatus & { activation?: Activation };
export function publicStatus({ activation: _, ...status }: Entry): ControllerUpdateStatus { return status; }
const invalid = () => new Error('Invalid or contradictory Controller update record.');
const timestamp = (value: number) => Number.isSafeInteger(value) && value >= 0;
function validate(entry: Entry) {
  if (!entry || !timestamp(entry.updatedAt) || !['idle', 'waiting', 'downloading', 'restarting', 'failed', 'succeeded'].includes(entry.phase)
    || Object.keys(entry).some(key => !['phase', 'version', 'operationId', 'message', 'updatedAt', 'failures', 'retryAfter', 'activation'].includes(key))
    || (entry.message !== undefined && typeof entry.message !== 'string')
    || (entry.retryAfter !== undefined && (entry.phase !== 'failed' || !timestamp(entry.retryAfter)))
    || (entry.failures !== undefined && (entry.phase !== 'failed' || !Number.isSafeInteger(entry.failures) || entry.failures < 1))) throw invalid();
  if (entry.phase === 'idle') {
    if (entry.activation !== undefined || entry.operationId !== undefined || entry.version !== undefined) throw invalid();
    return;
  }
  // Startup recovery can report a missing package without an operation.
  if (entry.phase === 'failed' && entry.message && entry.operationId === undefined && entry.version === undefined && entry.activation === undefined) return;
  if (typeof entry.operationId !== 'string' || !/^[A-Za-z0-9_-]{8,128}$/.test(entry.operationId) || !isControllerVersion(entry.version)) throw invalid();
  const intent = entry.activation;
  if (intent === undefined) return;
  if (typeof intent?.installationId !== 'string' || Object.keys(intent).some(key => !['installationId', 'clean', 'dispatched'].includes(key))) throw invalid();
  if (intent.clean === undefined && intent.dispatched === undefined) {
    // Old archives sometimes added the reader's installation ID to unbound records.
    delete entry.activation;
    return;
  }
  if (typeof intent.clean !== 'boolean' || typeof intent.dispatched !== 'boolean'
    || (entry.phase !== 'failed' && intent.dispatched !== ['restarting','succeeded'].includes(entry.phase))) throw invalid();
}

export function updateHistory(stateDir: string, installationId: string) {
  const root = join(stateDir, 'controller-updates');
  const head = join(root, 'status.json');
  // Storage grows with unique operations. Eviction would allow an old ID to run again.
  const archive = (installation: string | undefined, id: string) => join(root, 'operations',
    createHash('sha256').update(JSON.stringify([installation, id])).digest('hex') + '.json');
  async function read(path: string): Promise<Entry | undefined> {
    try {
      const entry = JSON.parse(await readFile(path, 'utf8')) as Entry;
      validate(entry);
      return entry;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      return undefined;
    }
  }
  async function checkedArchive(id: string, installation: string | undefined, latest?: Entry) {
    const saved = await read(archive(installation, id));
    if (!saved) return undefined;
    if (saved.operationId !== id || (saved.activation && saved.activation.installationId !== installation)) throw invalid();
    if (latest && (saved.version !== latest.version || saved.activation?.clean !== latest.activation?.clean
      || saved.activation?.dispatched !== latest.activation?.dispatched
      || (saved.phase === 'succeeded' && latest.phase !== 'succeeded'))) throw invalid();
    return saved;
  }
  async function current(observedLegacy?: ControllerUpdateStatus) {
    const entry = await read(head);
    if (entry?.activation && entry.activation.installationId !== installationId) return undefined;
    if (entry?.operationId) await checkedArchive(entry.operationId, installationId, entry);
    if (installationId && !entry?.activation && entry?.phase === 'succeeded'
      && (!observedLegacy || entry.operationId !== observedLegacy.operationId || entry.version !== observedLegacy.version)) return undefined;
    return entry;
  }
  async function preserve() {
    const entry = await read(head);
    if (!entry?.operationId) return;
    const installation = entry.activation?.installationId;
    await checkedArchive(entry.operationId, installation, entry);
    await atomicPrivate(archive(installation, entry.operationId), JSON.stringify(entry));
  }
  async function lookup(id: string) {
    const latest = await read(head);
    const match = latest?.operationId === id && (!latest.activation || latest.activation.installationId === installationId) ? latest : undefined;
    const saved = await checkedArchive(id, installationId, match);
    const entry = match ?? saved ?? await checkedArchive(id, undefined);
    if (!entry) return undefined;
    let outcome: 'unknown' | 'applied' | 'absent' = 'unknown';
    if (entry.activation?.installationId && entry.phase === 'succeeded') outcome = 'applied';
    if (entry.activation && entry.phase === 'failed' && !entry.activation.dispatched) outcome = 'absent';
    return { outcome, version: entry.version, clean: entry.activation?.clean, status: publicStatus(entry) };
  }
  async function save(status: ControllerUpdateStatus, activation?: Activation, rejected = false) {
    const entry = { ...status, activation };
    validate(entry);
    const data = JSON.stringify(entry);
    if (status.phase === 'failed' && (activation?.dispatched || rejected)) {
      const prior = await current();
      if (!prior?.activation?.dispatched || prior.operationId !== status.operationId || prior.version !== status.version
        || prior.activation.clean !== activation?.clean || prior.phase !== 'restarting') throw invalid();
      if (rejected) {
        // Only a correlated refusal can replace a dispatch intent with a retryable failure.
        const saved = await checkedArchive(status.operationId!, installationId, prior);
        if (!saved?.activation?.dispatched || saved.phase !== 'restarting') throw invalid();
      }
    }
    if (status.operationId && (status.phase === 'restarting' || rejected)) {
      await atomicPrivate(archive(installationId, status.operationId), data);
    }
    await atomicPrivate(head, data);
  }
  return { current, preserve, lookup, save };
}
