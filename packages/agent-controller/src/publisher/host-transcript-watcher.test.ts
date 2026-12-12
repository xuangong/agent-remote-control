import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import type { AgentCapabilities, AgentProviderAdapter } from '@orchardworks/agent-provider-sdk';

import type { AgentHostProviderRegistration } from '../session-core/types.js';
import { item } from '../test-utils/journal-scripted-session.js';
import { createHostTranscriptWatcher, durableLedgerFiles } from './host-transcript-watcher.js';
import type { JournalPublisher } from './journal-publisher.js';
import { fileWatcherLedger } from './transcript-watcher.js';

let directory: string | undefined;
afterEach(async () => { if (directory) await rm(directory, { recursive: true, force: true }); directory = undefined; });

describe('the ledger files on disk', () => {
  it('removes temporary files a process left in the middle of a write when the ledger opens, and keeps the cursors', async () => {
    directory = await mkdtemp(join(tmpdir(), 'arc-ledger-'));
    const ledger = fileWatcherLedger(directory, durableLedgerFiles(directory));
    ledger.setCursor('claude:a', 'cursor-a');
    const cursorFile = (await readdir(directory)).find(name => name.endsWith('.cursor'))!;
    await writeFile(join(directory, `${cursorFile}.4242.tmp`), '{"cursor":"half');
    await writeFile(join(directory, 'covered-since.json.17.tmp'), '');
    const reopened = fileWatcherLedger(directory, durableLedgerFiles(directory));
    expect((await readdir(directory)).filter(name => name.endsWith('.tmp'))).toEqual([]);
    expect(reopened.cursor('claude:a')).toEqual({ state: 'saved', cursor: 'cursor-a' });
  });

  it('writes a cursor whole and leaves no temporary file behind', async () => {
    directory = await mkdtemp(join(tmpdir(), 'arc-ledger-'));
    const ledger = fileWatcherLedger(directory, durableLedgerFiles(directory));
    ledger.setCursor('claude:a', 'first');
    ledger.setCursor('claude:a', 'second');
    const names = await readdir(directory);
    expect(names.filter(name => name.endsWith('.tmp'))).toEqual([]);
    expect(names.filter(name => name.endsWith('.cursor') || name.endsWith('.previous'))).toHaveLength(2);
    expect(ledger.cursor('claude:a')).toEqual({ state: 'saved', cursor: 'second' });
  });
});

type Head = { capabilities: AgentCapabilities; runtimeInfo: { connection?: { state: string } } };

/**
 * A Controller whose one session gained an item after its start was recorded, and a journal publisher that takes every append at once
 * and keeps the head each append's source holds when the append ends: the last head its publication sent.
 */
async function appendOnce(readOnly: boolean): Promise<Head[]> {
  directory = await mkdtemp(join(tmpdir(), 'arc-watcher-'));
  const heads: Head[] = [];
  const sources = new Map<string, { snapshot(): { payload: Head } }>();
  const journals = {
    publisherOf: () => undefined,
    attach: ({ agentId, source }: { agentId: string; source: { snapshot(): { payload: Head } } }) => { sources.set(agentId, source); return true; },
    live: (agentId: string) => sources.has(agentId),
    release: async (agentId: string) => {
      // What the source does after its items were read is published until the release.
      for (let turn = 0; turn < 5; turn += 1) await new Promise(resolve => setImmediate(resolve));
      heads.push(sources.get(agentId)!.snapshot().payload);
      return true;
    },
    granted: () => true,
    reportBackfill: () => {},
  } as unknown as JournalPublisher;
  let written = 0;
  const adapter = {
    descriptor: { providerId: 'fake', displayName: 'Fake', ...(readOnly ? { sessionAccess: { readOnly: true as const } } : {}) },
    journal: { itemIdentity: 1 },
    followNativeTimeline: async (_id: string, read: { cursor?: string }) => read.cursor === '0' ? { observations: [item('history', 'm1', 'Done for today.')], cursor: String(written = 1) } : { observations: [], cursor: String(written) },
  } as unknown as AgentProviderAdapter;
  const registration = { adapter, directory: { providerId: 'fake', list: async () => [{ providerId: 'fake', nativeSessionId: 'bot-1', title: 'Bot', createdAt: new Date(0).toISOString(), updatedAt: new Date().toISOString(), state: 'idle' }] } } as unknown as AgentHostProviderRegistration;
  const watcher = createHostTranscriptWatcher({ directory, journals, registrations: () => [registration], limits: { pollMs: 60_000, listMs: 0 } });
  await watcher.pass();
  await watcher.pass();
  watcher.stop();
  return heads;
}

describe('the head an append publishes', () => {
  it('says the session takes messages and its runtime is not unavailable, so a bot let sleep while its last words are appended keeps its composer open', async () => {
    const heads = await appendOnce(false);
    expect(heads).toHaveLength(1);
    expect(heads[0]!.capabilities.sendMessage).toBe(true);
    expect(heads[0]!.runtimeInfo.connection?.state ?? 'connected').toBe('connected');
  });

  it('says a session of a read-only provider takes none', async () => {
    const heads = await appendOnce(true);
    expect(heads).toHaveLength(1);
    expect(heads[0]!.capabilities.sendMessage).toBe(false);
  });
});
