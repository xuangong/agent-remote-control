import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ControllerUpdateStatus } from '@orchardworks/agent-remote-protocol';
import { atomicPrivate } from './autostart-state.js';

/** The launcher updates the head in place. Archive it before the next request replaces it.
 * A receipt describes local launcher activation only. Missing evidence never proves absence. */
export type Activation = { installationId: string; clean?: boolean; dispatched?: boolean };
type Entry = ControllerUpdateStatus & { activation?: Activation };
export function publicStatus({ activation: _, ...status }: Entry): ControllerUpdateStatus { return status; }

export function updateHistory(stateDir: string, installationId: string) {
  const root = join(stateDir, 'controller-updates');
  const head = join(root, 'status.json');
  const archive = (installation: string, id: string) => join(root, 'operations',
    createHash('sha256').update(JSON.stringify([installation, id])).digest('hex') + '.json');
  async function read(path: string): Promise<Entry | undefined> {
    try {
      const entry = JSON.parse(await readFile(path, 'utf8')) as Entry;
      const intent = entry?.activation;
      if (!entry?.phase || (intent !== undefined && (typeof intent?.installationId !== 'string'
        || (intent.clean !== undefined && typeof intent.clean !== 'boolean')
        || (intent.dispatched !== undefined && typeof intent.dispatched !== 'boolean')))) {
        throw new Error('Invalid Controller update record.');
      }
      return entry;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      return undefined;
    }
  }
  async function current() {
    const entry = await read(head);
    return entry?.activation && entry.activation.installationId !== installationId ? undefined : entry;
  }
  async function preserve() {
    const entry = await read(head);
    if (!entry?.operationId || !entry.version) return;
    // Older launchers did not record install mode or the point of dispatch.
    entry.activation ??= { installationId };
    await atomicPrivate(archive(entry.activation.installationId, entry.operationId), JSON.stringify(entry));
  }
  async function lookup(id: string) {
    const latest = await current();
    const entry = latest?.operationId === id ? latest : await read(archive(installationId, id));
    if (!entry) return undefined;
    if (entry.operationId !== id || !entry.version || (entry.activation?.installationId ?? installationId) !== installationId) {
      throw new Error('Mismatched Controller update record.');
    }
    const outcome = entry.phase === 'succeeded' ? 'applied' as const
      : entry.phase === 'failed' && entry.activation?.dispatched === false ? 'absent' as const : 'unknown' as const;
    return { outcome, version: entry.version, clean: entry.activation?.clean, status: publicStatus(entry) };
  }
  async function save(status: ControllerUpdateStatus, activation?: Activation) {
    const data = JSON.stringify({ ...status, activation });
    // An older Controller may replace the head without archiving it.
    if (status.phase === 'restarting' && status.operationId) {
      await atomicPrivate(archive(installationId, status.operationId), data);
    }
    await atomicPrivate(head, data);
  }
  return { current, preserve, lookup, save };
}
