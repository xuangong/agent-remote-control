import { randomUUID } from 'node:crypto';
import { closeSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';

import {
  AgentOperationRejectedError,
  type AgentCapabilities, type AgentRuntimeInfo, type AgentSession, type ProviderObservation, type ProviderStreamItem,
} from '@orchardworks/agent-provider-sdk';
import { AgentManager } from '@orchardworks/agent-session-runtime';

import type { AgentHostProviderRegistration } from '../session-core/types.js';
import type { JournalPublisher } from './journal-publisher.js';
import { createTranscriptWatcher, fileWatcherLedger, type LedgerFiles, type TranscriptWatcher, type TranscriptWatcherLimits, type WatchedSession } from './transcript-watcher.js';

/**
 * What the head of an append says the session can do. The head describes the session to the pages that read its journal, not this
 * publication: a page's message opens the session's runtime (`host-warm-set.md`, W14), so the session takes messages unless its
 * provider's sessions are read-only. A head that said otherwise would close the composer of a bot that was just let sleep while its
 * last words were appended (`bot-presence.md`, P12).
 */
function followedCapabilities(readOnly: boolean): AgentCapabilities {
  return { history: true, sendMessage: !readOnly, steer: false, cancel: false, readResource: false, interactions: { question: false, planApproval: false, toolApproval: false } };
}

/**
 * Items a transcript watcher read, as a session for an agent manager: its stream is those items and a history boundary, and nothing
 * more. The stream stays open until the publication is released: a stream that ended would be a runtime that failed, and the head
 * published meanwhile would tell the session's pages its agent is unavailable.
 */
class FollowedItems implements AgentSession {
  readonly capabilities: AgentCapabilities;
  private disposed!: () => void;
  private readonly ended = new Promise<void>(resolve => { this.disposed = resolve; });
  constructor(readonly providerId: string, readonly nativeSessionId: string, private readonly observations: readonly ProviderObservation[], readOnly: boolean) {
    this.capabilities = followedCapabilities(readOnly);
  }
  async *observe(): AsyncIterable<ProviderStreamItem> {
    for (const observation of this.observations) yield observation;
    yield { type: 'history_boundary' };
    await this.ended;
  }
  async runtimeInfo(): Promise<AgentRuntimeInfo> {
    return { providerId: this.providerId, sessionId: this.nativeSessionId, status: 'idle', persistence: { providerId: this.providerId, sessionId: this.nativeSessionId, opaque: '{}' } };
  }
  async sendMessage(): Promise<void> { throw new AgentOperationRejectedError('followed_only', 'Items read from a transcript take no input.'); }
  async respondToInteraction(): Promise<void> { throw new AgentOperationRejectedError('followed_only', 'Items read from a transcript have no interactions.'); }
  async dispose(): Promise<void> { this.disposed(); }
}

/** Makes a rename in `directory` durable; a file system that cannot sync a directory keeps the rename as the kernel does. */
function syncDirectory(directory: string): void {
  let handle: number | undefined;
  try { handle = openSync(directory, 'r'); fsyncSync(handle); } catch { /* Not every file system syncs a directory. */ } finally { if (handle !== undefined) closeSync(handle); }
}

/**
 * The ledger's files on disk: a write is a temporary file, synced, renamed over the old one, and the rename synced. Temporary files a
 * process left when it ended in the middle of a write are removed when the ledger is opened: no write of this process is under way yet.
 */
export function durableLedgerFiles(directory: string): LedgerFiles {
  let names: string[] = [];
  try { names = readdirSync(directory); } catch { /* No ledger yet. */ }
  for (const name of names) if (name.endsWith('.tmp')) rmSync(join(directory, name), { force: true });
  return {
    read: path => { try { return readFileSync(path, 'utf8'); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error; } },
    writeAtomic: (path, text) => {
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      const temporary = `${path}.${process.pid}.tmp`;
      const handle = openSync(temporary, 'w', 0o600);
      try { writeSync(handle, text); fsyncSync(handle); } finally { closeSync(handle); }
      renameSync(temporary, path);
      syncDirectory(dirname(path));
    },
    rename: (from, to) => { renameSync(from, to); syncDirectory(dirname(to)); },
  };
}

/** How long an append waits for its journal to take the items. */
const APPEND_WAIT_MS = 30_000;

/**
 * The transcript watcher of a Controller (`transcript-watcher.ts`): the sessions of every provider that follows transcripts and
 * publishes journals; new items are appended through a publication that opens with them (`opening: 'append'`) and is released once
 * the Relay holds them. A runtime attached meanwhile supersedes it, and the append is tried again at the next pass.
 */
export function createHostTranscriptWatcher(options: {
  directory: string;
  limits?: Partial<TranscriptWatcherLimits>;
  journals: JournalPublisher;
  registrations(): readonly Pick<AgentHostProviderRegistration, 'adapter' | 'directory'>[];
}): TranscriptWatcher {
  const { journals } = options;
  const followers = () => options.registrations().filter(({ adapter }) => adapter.followNativeTimeline !== undefined && adapter.journal !== undefined);
  const adapterOf = (providerId: string) => followers().find(({ adapter }) => adapter.descriptor.providerId === providerId)?.adapter;
  return createTranscriptWatcher({
    sessions: async () => {
      const found: WatchedSession[] = [];
      for (const { directory } of followers()) {
        for (const summary of await Promise.resolve(directory.list()).catch(() => [])) {
          const createdAt = Date.parse(summary.createdAt), updatedAt = Date.parse(summary.updatedAt);
          found.push({ providerId: summary.providerId, nativeSessionId: summary.nativeSessionId, createdAt: Number.isFinite(createdAt) ? createdAt : 0,
            updatedAt: Number.isFinite(updatedAt) ? updatedAt : Number.NaN });
        }
      }
      return found;
    },
    follow: async (session, read) => {
      const adapter = adapterOf(session.providerId);
      if (!adapter?.followNativeTimeline) throw new Error('The provider of a watched session no longer follows transcripts.');
      return adapter.followNativeTimeline(session.nativeSessionId, read);
    },
    published: key => journals.publisherOf(key) !== undefined,
    append: async (session, observations) => {
      const adapter = adapterOf(session.providerId);
      if (!adapter) throw new Error('The provider of a watched session is not registered.');
      const agentId = `followed-${randomUUID()}`;
      const manager = await AgentManager.attach({ agentId, provider: adapter.descriptor, journalContract: true, epoch: `followed-${randomUUID()}`,
        session: new FollowedItems(session.providerId, session.nativeSessionId, observations, adapter.descriptor.sessionAccess?.readOnly === true) });
      try {
        await manager.ready;
        if (!journals.attach({ agentId, providerId: session.providerId, nativeSessionId: session.nativeSessionId, source: manager, opening: 'append' })) throw new Error('The session cannot be published.');
        const deadline = Date.now() + APPEND_WAIT_MS;
        while (!journals.live(agentId)) {
          if (Date.now() > deadline || journals.publisherOf(`${session.providerId}:${session.nativeSessionId}`) !== agentId) throw new Error('The journal did not take the items.');
          await new Promise(resolve => setTimeout(resolve, 50));
        }
      } finally {
        await journals.release(agentId).catch(() => false);
        await manager.close().catch(() => undefined);
      }
    },
    granted: () => journals.granted(),
    reportReach: reach => { journals.reportBackfill(reach); },
    ledger: fileWatcherLedger(options.directory, durableLedgerFiles(options.directory)),
    now: Date.now,
    schedule: (callback, delayMs) => { const timer = setTimeout(callback, delayMs); timer.unref?.(); return timer; },
    cancel: timer => clearTimeout(timer as ReturnType<typeof setTimeout>),
  }, options.limits);
}
