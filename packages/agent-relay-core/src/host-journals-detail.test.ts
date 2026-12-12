import { MemoryJournalStore } from '@orchardworks/agent-remote-journal';
import { withoutDetail, type JournalPublishEntry } from '@orchardworks/agent-remote-protocol';
import { describe, expect, it } from 'vitest';

import { createHostJournals, type HostJournals, type JournalOpened } from './host-journals.js';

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
const prepend = (sequence: number, itemKeys: string[], output = 'out'): JournalPublishEntry => ({
  sequence, op: 'prepend',
  items: itemKeys.map(key => ({ row: hollowCall(key, output, 0), digest: `digest-${key}` })),
});
const open = (journals: HostJournals, sessionKey = SESSION, hostId = HOST) => journals.open(hostId, sessionKey, 'controller-1', {}) as Promise<JournalOpened>;
const tail = { requestId: 'p', agentId: 'a', direction: 'tail' as const, limit: 20 };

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
    await journals.publish(HOST, SESSION, 1, [append(1, message('live', 'hello')), prepend(2, ['b1'])]);
    expect(await journals.fill(HOST, SESSION, [{ row: wholeCall('b1', 'out', 0), digest: 'digest-rewritten' }])).toEqual({ filled: [], mismatched: ['b1'], unknown: [] });
    expect((await journals.items(HOST, SESSION, ['b1']))?.hollow).toEqual(['b1']);
  });
});
