import { describe, expect, it } from 'vitest';
import { withoutDetail, type AgentTimelineItem } from '@orchardworks/agent-remote-protocol';

import { bodyFromRow } from './journal-items.js';
import { expectNoChange, openJournal, text } from './journal.test-fixture.js';
import { SessionJournal } from './session-journal.js';
import { sequentialEpochs } from './testing.js';
import type { JournalRowInput } from './types.js';

const encoder = new TextEncoder();
const utf8 = (value: unknown) => encoder.encode(JSON.stringify(value)).length;

/** The size of a journal measured from scratch, as the running size must equal it. */
function expectSizeToHold(journal: SessionJournal, label: string): void {
  const { meta, items } = journal.state();
  const expected = utf8(meta) + items.reduce((total, item) => total + utf8(item), 0);
  expect(journal.residentBytes(), `${label}: residentBytes`).toBe(expected);
  expect(new SessionJournal(journal.state(), sequentialEpochs()).residentBytes(), `${label}: after a reload`).toBe(expected);
}

const wholeCall = (itemKey: string, output: string, turnId = 'turn-1'): JournalRowInput => ({
  itemKey, providerId: 'codex', sourceKey: `${itemKey}:call`, occurredAt: 1_725_000_000_000, turnId,
  item: { type: 'tool_call', callId: itemKey, name: 'shell', status: 'completed', error: null, detail: { type: 'shell', command: 'pnpm test' }, result: { content: [{ type: 'text', text: output }], exitCode: 0 } },
});
const hollowCall = (itemKey: string, output: string, turnId = 'turn-1'): JournalRowInput => {
  const whole = wholeCall(itemKey, output, turnId);
  return { ...whole, item: withoutDetail(whole.item), detail: 'host' };
};
const thinking = (itemKey: string, turnId: string): JournalRowInput => ({
  itemKey, providerId: 'codex', sourceKey: `${itemKey}:think`, occurredAt: 1_725_000_000_000, turnId, item: { type: 'reasoning', text: 'Compare the two plans first.' },
});
const tail = { requestId: 'r', agentId: 'a', direction: 'tail' as const, limit: 20 };
const entriesOf = (journal: SessionJournal, request: Partial<typeof tail> & { itemDetail?: boolean } = {}) => {
  const result = journal.page({ ...tail, ...request }, { olderBeyondJournal: false });
  if (result.kind !== 'page') throw new Error('The page needs a fill.');
  return result.page.payload.entries;
};

describe('items without their detail', () => {
  it('stores a prepended item as it came, with the digest of the whole item, and counts the backfill bytes', () => {
    const { journal, publish } = openJournal();
    journal.append(publish(), text('m1', 'm1', 'live'));
    journal.prepend(publish(), [{ row: hollowCall('c0', 'Tests 971 passed', 'turn-0'), digest: 'digest-c0' }], 500);
    const stored = journal.state().items.find(item => item.itemKey === 'c0');
    expect(stored).toMatchObject({ detail: 'host', digest: 'digest-c0', state: 'complete', body: { item: { type: 'tool_call', callId: 'c0' } } });
    expect(stored?.body?.item).not.toHaveProperty('result');
    expect(journal.backfillBytes).toBe(500);
    journal.prepend(publish(), [{ row: hollowCall('c-1', 'out', 'turn--1'), digest: 'digest-c-1' }], 250);
    expect(journal.backfillBytes).toBe(750);
    expectSizeToHold(journal, 'after prepends');
  });

  it('refuses a prepended item without its detail that has no digest, and a live row marked without its detail', () => {
    const { journal, publish } = openJournal();
    expectNoChange(journal, () => journal.prepend(publish(), [{ row: hollowCall('c0', 'x') }]), /digest of the whole item/);
    expectNoChange(journal, () => journal.append(publish(), hollowCall('c1', 'x')), /live row is the whole item/);
  });

  it('shows the detail mark only to a reader that asked for it', () => {
    const { journal, publish } = openJournal();
    journal.append(publish(), text('m1', 'm1', 'live', 'turn-2'));
    journal.prepend(publish(), [{ row: hollowCall('c0', 'out', 'turn-1'), digest: 'digest-c0' }]);
    expect(entriesOf(journal, { itemDetail: true }).map(entry => entry.detail)).toEqual(['host', undefined]);
    expect(entriesOf(journal).map(entry => 'detail' in entry)).toEqual([false, false]);
    expect(entriesOf(journal, { itemDetail: true })[0]).not.toHaveProperty('item.result');
  });

  it('is restored by a fill with the whole item whose digest matches, keeping the time, collapse marks and resources', () => {
    const { journal, publish } = openJournal();
    journal.append(publish(), text('m1', 'm1', 'live', 'turn-2'));
    journal.prepend(publish(), [{ row: hollowCall('c0', 'Tests 971 passed', 'turn-1'), digest: 'digest-c0' }]);
    const whole = wholeCall('c0', 'Tests 971 passed', 'turn-1');
    expect(journal.fill('c0', bodyFromRow(whole), 'other')).toBe('mismatch');
    expect(journal.whole('c0')).toBe(false);
    expect(journal.fill('c0', bodyFromRow(whole), 'digest-c0')).toBe('filled');
    expect(journal.whole('c0')).toBe(true);
    expect(journal.wholeEntry('c0')?.item).toEqual(whole.item);
    expect(journal.state().items[0]).not.toHaveProperty('detail');
    expect(entriesOf(journal, { itemDetail: true }).map(entry => entry.detail)).toEqual([undefined, undefined]);
    expectSizeToHold(journal, 'after the fill');
  });

  it('is a whole item again when a live row of a tool call replaces it, and refuses a row that would add to a reasoning it lacks', () => {
    const { journal, publish } = openJournal();
    journal.append(publish(), text('m1', 'm1', 'live', 'turn-2'));
    journal.prepend(publish(), [{ row: hollowCall('c0', 'old', 'turn-1'), digest: 'digest-c0' }, { row: { ...thinking('r0', 'turn-1'), item: withoutDetail(thinking('r0', 'turn-1').item), detail: 'host' as const }, digest: 'digest-r0' }]);
    expectNoChange(journal, () => journal.append(publish(), thinking('r0', 'turn-1')), /no whole body/);
    journal.append(publish(), wholeCall('c0', 'new', 'turn-1'));
    expect(journal.state().items.find(item => item.itemKey === 'c0')).toMatchObject({ state: 'open', body: { item: { result: { content: [{ text: 'new' }] } } } });
    expect(journal.state().items.find(item => item.itemKey === 'c0')).not.toHaveProperty('detail');
    expect(journal.state().items.find(item => item.itemKey === 'c0')).not.toHaveProperty('digest');
  });
});

describe('eviction keeps words', () => {
  function seeded() {
    const { journal, publish } = openJournal();
    journal.append(publish(), text('u1', 'u1', 'Ship the release', 'turn-1'));
    journal.complete(publish(), 'u1', 'digest-u1');
    journal.append(publish(), wholeCall('c1', 'Tests 971 passed', 'turn-1'));
    journal.complete(publish(), 'c1', 'digest-c1');
    journal.append(publish(), thinking('r1', 'turn-1'));
    journal.complete(publish(), 'r1', 'digest-r1');
    journal.append(publish(), text('m2', 'm2', 'latest', 'turn-2'));
    return { journal, publish };
  }

  it('keeps a message whole and an item that has detail without it, marked, outside the retained window', () => {
    const { journal } = seeded();
    expect(journal.evict(1, 0, 'words')).toEqual(['c1', 'r1']);
    expect(journal.whole('u1')).toBe(true);
    expect(journal.whole('c1')).toBe(false);
    expect(journal.resident('c1')).toBe(true);
    const byKey = new Map(journal.state().items.map(item => [item.itemKey, item] as const));
    expect(byKey.get('c1')).toMatchObject({ detail: 'host', digest: 'digest-c1', body: { item: { type: 'tool_call', name: 'shell', detail: { type: 'shell', command: 'pnpm test' } } } });
    expect(byKey.get('c1')?.body?.item).not.toHaveProperty('result');
    expect(byKey.get('r1')?.body?.item).toEqual({ type: 'reasoning', text: '' });
    expect(entriesOf(journal, { itemDetail: true }).map(entry => entry.detail)).toEqual([undefined, 'host', 'host', undefined]);
    expectSizeToHold(journal, 'after the routine eviction');
  });

  it('lets the same items go again only as the last resort, which drops the body and the mark, and a fill restores it', () => {
    const { journal } = seeded();
    journal.evict(1, 0, 'words');
    expect(journal.evict(1, 0, 'words')).toEqual([]);
    expect(journal.evict(1)).toEqual(['u1', 'c1', 'r1']);
    expect(journal.state().items.every(item => item.body === null && item.detail === undefined || item.itemKey === 'm2')).toBe(true);
    expect(journal.page(tail, { olderBeyondJournal: false })).toMatchObject({ kind: 'missing', itemKeys: ['u1', 'c1', 'r1'] });
    expect(journal.fill('c1', bodyFromRow(wholeCall('c1', 'Tests 971 passed')), 'digest-c1')).toBe('filled');
    expect(journal.whole('c1')).toBe(true);
    expectSizeToHold(journal, 'after the last-resort eviction and a fill');
  });

  it('evicts a range the same way, and never an item that is open, live-only or without a digest', () => {
    const { journal, publish } = seeded();
    journal.append(publish(), wholeCall('c2', 'open one', 'turn-2'));
    expect(journal.evictRange(0, 1000, 'words')).toEqual(['c1', 'r1']);
    expect(journal.whole('c2')).toBe(true);
  });

  it('counts the bytes of the backfill until a replacement starts the journal again', () => {
    const { journal, publish } = seeded();
    journal.prepend(publish(), [{ row: hollowCall('c0', 'x', 'turn-0'), digest: 'digest-c0' }], 900);
    journal.evict(1, 0, 'words');
    expect(journal.backfillBytes).toBe(900);
    expect(journal.sync(publish(), [{ row: text('n1', 'n1', 'fresh', 'turn-9'), digest: 'digest-n1' }], { roomBytes: Number.MAX_SAFE_INTEGER }).outcome).toBe('replaced');
    expect(journal.backfillBytes).toBe(0);
    expectSizeToHold(journal, 'after the replacement');
  });

  it('matches a window by digest, so a Controller that sends the whole items finds the held items without their detail unchanged', () => {
    const { journal, publish } = seeded();
    journal.evict(1, 0, 'words');
    const window = [
      { row: text('u1', 'u1', 'Ship the release', 'turn-1'), digest: 'digest-u1' }, { row: wholeCall('c1', 'Tests 971 passed'), digest: 'digest-c1' },
      { row: thinking('r1', 'turn-1'), digest: 'digest-r1' }, { row: text('m2', 'm2', 'latest', 'turn-2') },
    ];
    expect(journal.sync(publish(), window, { roomBytes: Number.MAX_SAFE_INTEGER }).outcome).not.toBe('replaced');
    expect(journal.whole('c1')).toBe(false);
  });
});

describe('an item without its detail in a body of another kind', () => {
  it('leaves a user message, a plan and an error whole', () => {
    const items: AgentTimelineItem[] = [{ type: 'user_message', text: 'hi' }, { type: 'todo', items: [{ text: 'Build', completed: true }] }];
    expect(items.map(item => withoutDetail(item))).toEqual(items);
  });
});
