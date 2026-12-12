import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

import { AgentManager } from '@orchardworks/agent-session-runtime';

import type { AgentHostProviderRegistration } from '../session-core/types.js';
import { createHistoryBackfill, fileBackfillLedger, type BackfillCandidate, type HistoryBackfill, type HistoryBackfillLimits } from './history-backfill.js';
import type { JournalPublisher } from './journal-publisher.js';
import { NativeHistorySession } from './native-history-session.js';

/**
 * The history backfill of a Controller (history-backfill.md): every native session of a provider that reads history without
 * its runtime and publishes journals is published into its journal, newest activity first, while no turn runs on the Host.
 * A session no runtime publishes is followed through a `NativeHistorySession` under an agent id of its own, which a real
 * attachment of the session supersedes; the ledger lives in `file`.
 */
export function createHostHistoryBackfill(options: {
  file: string;
  limits?: Partial<HistoryBackfillLimits>;
  journals: JournalPublisher;
  registrations(): readonly Pick<AgentHostProviderRegistration, 'adapter' | 'directory'>[];
  hostBusy(): boolean;
}): HistoryBackfill {
  const { journals } = options;
  const readers = () => options.registrations().filter(({ adapter }) => adapter.readNativeTimeline !== undefined && adapter.journal !== undefined);
  return createHistoryBackfill({
    candidates: async () => {
      const found: BackfillCandidate[] = [];
      for (const { directory } of readers()) {
        const summaries = await Promise.resolve(directory.list()).catch(() => []);
        for (const summary of summaries) {
          const updatedAt = Date.parse(summary.updatedAt);
          found.push({ providerId: summary.providerId, nativeSessionId: summary.nativeSessionId, updatedAt: Number.isFinite(updatedAt) ? updatedAt : 0 });
        }
      }
      return found;
    },
    hostBusy: options.hostBusy,
    granted: () => journals.granted(),
    publisherOf: key => journals.publisherOf(key),
    backfillStep: (key, limit, pages) => journals.backfillStep(key, limit, pages),
    reportBackfill: reach => journals.reportBackfill(reach),
    openHistory: async candidate => {
      const registration = readers().find(({ adapter }) => adapter.descriptor.providerId === candidate.providerId);
      if (!registration) throw new Error('The provider of a backfilled session is not registered.');
      const agentId = `history-${randomUUID()}`;
      const manager = await AgentManager.attach({ agentId, provider: registration.adapter.descriptor, journalContract: true, epoch: `history-${randomUUID()}`,
        session: new NativeHistorySession(registration.adapter, candidate.providerId, candidate.nativeSessionId) });
      await manager.ready;
      journals.attach({ agentId, providerId: candidate.providerId, nativeSessionId: candidate.nativeSessionId, source: manager });
      return { close: async () => { await journals.release(agentId).catch(() => false); await manager.close().catch(() => undefined); } };
    },
    ledger: fileBackfillLedger(options.file, {
      read: path => { try { return readFileSync(path, 'utf8'); } catch { return undefined; } },
      write: (path, text) => { writeFileSync(path, text, { mode: 0o600 }); },
    }),
    now: Date.now,
    schedule: (callback, delayMs) => { const timer = setTimeout(callback, delayMs); timer.unref?.(); return timer; },
    cancel: timer => clearTimeout(timer as ReturnType<typeof setTimeout>),
  }, options.limits);
}
