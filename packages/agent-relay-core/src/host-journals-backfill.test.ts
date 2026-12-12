import { MemoryJournalStore } from '@orchardworks/agent-remote-journal';
import { withoutDetail, type JournalPublishEntry } from '@orchardworks/agent-remote-protocol';
import { describe, expect, it } from 'vitest';

import { createHostJournals, type HostJournals, type JournalOpened } from './host-journals.js';
import { createPartitionJournals, serveJournalPartition } from './journal-partition.js';

const HOST = 'host-1';
const SESSION = 'codex:thread-1';
const KEY = `${HOST}:${SESSION}`;

const wholeCall = (itemKey: string, output: string, turn = 1) => ({
  itemKey, providerId: 'codex', sourceKey: `${itemKey}:call`, occurredAt: 1_725_000_000_000, turnId: `turn-${turn}`,
  item: { type: 'tool_call' as const, callId: itemKey, name: 'shell', status: 'completed' as const, error: null, detail: { type: 'shell' as const, command: 'pnpm test' }, result: { content: [{ type: 'text' as const, text: output }], exitCode: 0 } },
});
const hollowCall = (itemKey: string, output: string, turn = 1) => {
  const whole = wholeCall(itemKey, output, turn);
  return { ...whole, item: withoutDetail(whole.item), detail: 'host' as const };
};
const message = (itemKey: string, text: string, turn = 1) => ({
  itemKey, providerId: 'codex', sourceKey: `${itemKey}:${text.length}`, occurredAt: 1_725_000_000_000, turnId: `turn-${turn}`,
  item: { type: 'assistant_message' as const, text, messageId: itemKey },
});
const append = (sequence: number, row: ReturnType<typeof message> | ReturnType<typeof wholeCall>): JournalPublishEntry => ({ sequence, op: 'append', row });
const complete = (sequence: number, itemKey: string): JournalPublishEntry => ({ sequence, op: 'complete', itemKey, digest: `digest-${itemKey}` });
const prepend = (sequence: number, itemKeys: string[], backfill: boolean, output = 'out'): JournalPublishEntry => ({
  sequence, op: 'prepend', ...(backfill ? { backfill: true as const } : {}),
  items: itemKeys.map(key => ({ row: hollowCall(key, output, 0), digest: `digest-${key}` })),
});
const open = (journals: HostJournals, sessionKey = SESSION, hostId = HOST) => journals.open(hostId, sessionKey, 'controller-1', {}) as Promise<JournalOpened>;
const tail = { requestId: 'p', agentId: 'a', direction: 'tail' as const, limit: 20 };

describe('the budgets of a history backfill', () => {
  it('refuses a backfill prepend that would take a session past its cap, keeps the journal whole and served, and leaves older history for a reader open', async () => {
    const store = new MemoryJournalStore();
    const journals = createHostJournals({ store, limits: { backfillSessionBytes: 3000 } });
    await open(journals);
    await journals.publish(HOST, SESSION, 1, [append(1, message('live', 'hello'))]);
    const first = await journals.publish(HOST, SESSION, 1, [prepend(2, ['b1', 'b2'], true)]);
    expect(first.refusal).toBeUndefined();
    const refused = await journals.publish(HOST, SESSION, 1, [prepend(3, Array.from({ length: 12 }, (_, at) => `c${at}`), true)]);
    expect(refused.refusal).toEqual({ sequence: 3, reason: 'quota_exceeded' });
    expect(refused.prependRefused).toBeUndefined();
    expect(refused.unserved).toBeUndefined();
    expect((await store.load(KEY))?.meta.incomplete).toBeUndefined();
    expect((await store.load(KEY))?.items.map(item => item.itemKey)).toEqual(['b1', 'b2', 'live']);
    expect((await journals.publish(HOST, SESSION, 1, [{ sequence: 3, op: 'append', row: message('later', 'still taken') }])).refusal).toBeUndefined();
  });

  it('treats a prepend a reader asked for as it always was, outside the backfill budget', async () => {
    const journals = createHostJournals({ store: new MemoryJournalStore(), limits: { backfillSessionBytes: 10, backfillHostBytes: 10 } });
    await open(journals);
    await journals.publish(HOST, SESSION, 1, [append(1, message('live', 'hello'))]);
    expect((await journals.publish(HOST, SESSION, 1, [prepend(2, ['older'], false)])).refusal).toBeUndefined();
  });

  it('counts the backfill of all sessions of a Host against the Host budget, also after the service restarts', async () => {
    const store = new MemoryJournalStore();
    const limits = { backfillHostBytes: 3700, backfillSessionBytes: 8 * 1024 * 1024 };
    const journals = createHostJournals({ store, limits });
    for (const session of ['codex:s1', 'codex:s2']) await open(journals, session);
    expect((await journals.publish(HOST, 'codex:s1', 1, [prepend(1, Array.from({ length: 6 }, (_, at) => `a${at}`), true)])).refusal).toBeUndefined();
    const second = await journals.publish(HOST, 'codex:s2', 1, [prepend(1, Array.from({ length: 6 }, (_, at) => `b${at}`), true)]);
    expect(second.refusal).toBeUndefined();
    const refused = await journals.publish(HOST, 'codex:s2', 1, [prepend(2, ['b-more'], true)]);
    expect(refused.refusal).toEqual({ sequence: 2, reason: 'quota_exceeded' });
    const restarted = createHostJournals({ store, limits });
    await open(restarted, 'codex:s2');
    const again = await restarted.publish(HOST, 'codex:s2', 2, [prepend(2, ['b-more'], true)]);
    expect(again.refusal).toEqual({ sequence: 2, reason: 'quota_exceeded' });
    // Another Host has its own budget.
    await open(restarted, 'codex:s1', 'host-2');
    expect((await restarted.publish('host-2', 'codex:s1', 1, [prepend(1, ['a0'], true)])).refusal).toBeUndefined();
  });

  it('frees the session\'s backfill when a window replaces its journal', async () => {
    const store = new MemoryJournalStore();
    const journals = createHostJournals({ store, limits: { backfillSessionBytes: 1000 } });
    await open(journals);
    await journals.publish(HOST, SESSION, 1, [append(1, message('live', 'hello')), prepend(2, ['b1', 'b2'], true)]);
    expect((await journals.publish(HOST, SESSION, 1, [prepend(3, ['b3', 'b4'], true)])).refusal).toEqual({ sequence: 3, reason: 'quota_exceeded' });
    await journals.publish(HOST, SESSION, 1, [{ sequence: 3, op: 'window', items: [{ row: message('fresh', 'new window', 9), digest: 'digest-fresh' }] }]);
    expect((await store.load(KEY))?.meta.backfillBytes).toBeUndefined();
    expect((await journals.publish(HOST, SESSION, 1, [prepend(4, ['b3', 'b4'], true)])).refusal).toBeUndefined();
  });
});

describe('items without their detail in the service', () => {
  it('keeps messages whole and lets the detail of a tool call go when it leaves the window, and a fill restores it', async () => {
    const store = new MemoryJournalStore();
    const journals = createHostJournals({ store, retention: { turns: 1, minItems: 0 } });
    await open(journals);
    await journals.publish(HOST, SESSION, 1, [append(1, message('u1', 'Ship the release')), complete(2, 'u1'), append(3, wholeCall('c1', 'Tests 971 passed')), complete(4, 'c1'), append(5, message('m2', 'latest', 2))]);
    const state = (await store.load(KEY))!.items;
    expect(state.map(item => [item.itemKey, item.body !== null, item.detail])).toEqual([['u1', true, undefined], ['c1', true, 'host'], ['m2', true, undefined]]);
    const page = await journals.page(HOST, SESSION, { ...tail, itemDetail: true }, false);
    expect(page?.kind === 'page' && page.page.payload.entries.map(entry => entry.detail)).toEqual([undefined, 'host', undefined]);
    const plain = await journals.page(HOST, SESSION, tail, false);
    expect(plain?.kind === 'page' && plain.page.payload.entries.map(entry => 'detail' in entry)).toEqual([false, false, false]);
    expect(await journals.items(HOST, SESSION, ['c1', 'u1', 'ghost'])).toMatchObject({ entries: [{ itemKey: 'u1' }], hollow: ['c1'], unknown: ['ghost'] });
    const filled = await journals.fill(HOST, SESSION, [{ row: wholeCall('c1', 'Tests 971 passed'), digest: 'digest-c1' }, { row: wholeCall('c9', 'x'), digest: 'digest-c9' }]);
    expect(filled).toEqual({ filled: ['c1'], mismatched: [], unknown: ['c9'] });
    const whole = await journals.items(HOST, SESSION, ['c1']);
    expect(whole?.entries[0]?.item).toMatchObject({ type: 'tool_call', result: { content: [{ text: 'Tests 971 passed' }] } });
    expect(await journals.fill(HOST, SESSION, [{ row: wholeCall('c1', 'changed'), digest: 'digest-other' }])).toMatchObject({ filled: ['c1'] });
  });

  it('refuses the fill of an item without its detail when the digest differs, and keeps it without its detail', async () => {
    const journals = createHostJournals({ store: new MemoryJournalStore() });
    await open(journals);
    await journals.publish(HOST, SESSION, 1, [append(1, message('live', 'hello')), prepend(2, ['b1'], true)]);
    expect(await journals.fill(HOST, SESSION, [{ row: wholeCall('b1', 'out', 0), digest: 'digest-rewritten' }])).toEqual({ filled: [], mismatched: ['b1'], unknown: [] });
    expect((await journals.items(HOST, SESSION, ['b1']))?.hollow).toEqual(['b1']);
  });

  it('reports the oldest item after each publication, and none for a journal that holds none', async () => {
    const journals = createHostJournals({ store: new MemoryJournalStore() });
    await open(journals);
    expect((await journals.publish(HOST, SESSION, 1, [{ sequence: 1, op: 'head', head: { snapshot: { id: 's', providerId: 'codex', createdAt: '2026-11-15T00:00:00.000Z', updatedAt: '2026-11-15T00:00:00.000Z', status: 'idle', activeTurn: null,
      capabilities: { history: true, sendMessage: true, steer: true, cancel: true, readResource: true, interactions: { question: true, planApproval: true, toolApproval: true } }, pendingInteractions: [], runtimeInfo: { providerId: 'codex', sessionId: 's', status: 'idle' } }, observedAt: 1 } }])).oldestItemKey).toBeUndefined();
    expect((await journals.publish(HOST, SESSION, 1, [append(2, message('m2', 'later'))])).oldestItemKey).toBe('m2');
    expect((await journals.publish(HOST, SESSION, 1, [prepend(3, ['b1'], true)])).oldestItemKey).toBe('b1');
  });
});

describe('the reach of a backfill', () => {
  it('is kept in memory per Host by the in-process service and by the primary over partitions, and dropped with the Host', async () => {
    const inProcess = createHostJournals({ store: new MemoryJournalStore() });
    const overPartitions = createPartitionJournals({ partition: () => serveJournalPartition(createHostJournals({ store: new MemoryJournalStore() })) });
    for (const journals of [inProcess, overPartitions]) {
      expect(journals.backfillReach(HOST)).toBeUndefined();
      journals.setBackfillReach(HOST, 1_720_000_000_000);
      journals.setBackfillReach('host-2', 1_700_000_000_000);
      expect(journals.backfillReach(HOST)).toBe(1_720_000_000_000);
      journals.setBackfillReach(HOST, 1_710_000_000_000);
      expect(journals.backfillReach(HOST)).toBe(1_710_000_000_000);
      await journals.deleteHost(HOST);
      expect(journals.backfillReach(HOST)).toBeUndefined();
      journals.setBackfillReach('host-2', null);
      expect(journals.backfillReach('host-2')).toBeUndefined();
    }
  });
});
