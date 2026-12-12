import { MemoryJournalStore, type JournalStore } from '@orchardworks/agent-remote-journal';
import type { JournalItemInput, JournalPublishEntry, ResourceBinding } from '@orchardworks/agent-remote-protocol';
import { describe, expect, it } from 'vitest';

import { createHostJournals, type HostJournals, type HostJournalsOptions, type JournalOpened } from './host-journals.js';
import { createJournalConnection, isJournalHostMessage } from './journal-uplink.js';
import { decodeRemoteHostUplinkMessage } from '@orchardworks/agent-remote-protocol';

const HOST = 'host-1';
const SESSION = 'codex:thread-1';
const KEY = `${HOST}:${SESSION}`;
const rowOf = (itemKey: string, text: string, extra: object = {}) => ({
  itemKey, providerId: 'codex', sourceKey: `${itemKey}:source`, occurredAt: 1_725_000_000_000, turnId: 'turn-1',
  item: { type: 'assistant_message' as const, text, messageId: itemKey }, ...extra,
});
const done = (itemKey: string, text = itemKey, extra: object = {}): JournalItemInput => ({ row: rowOf(itemKey, text, extra), digest: `digest-${itemKey}-${text.slice(0, 16)}-${text.length}` });
/** A completed shell call with `output`: the kind of item whose detail the journal lets go of outside the retained window. */
const doneCall = (itemKey: string, output: string, extra: object = {}): JournalItemInput => ({
  row: { itemKey, providerId: 'codex', sourceKey: `${itemKey}:source`, occurredAt: 1_725_000_000_000, turnId: 'turn-1',
    item: { type: 'tool_call' as const, callId: itemKey, name: 'shell', status: 'completed' as const, error: null, detail: { type: 'shell' as const, command: 'pnpm test' }, result: { content: [{ type: 'text' as const, text: output }], exitCode: 0 } }, ...extra },
  digest: `digest-${itemKey}-${output.length}`,
});
const liveItem = (itemKey: string): JournalItemInput => done(itemKey, itemKey, { liveOnly: true });
const snapshot = {
  id: 'session-1', providerId: 'codex', createdAt: '2026-11-15T00:00:00.000Z', updatedAt: '2026-11-15T00:00:01.000Z', status: 'idle' as const, activeTurn: null,
  capabilities: { history: true, sendMessage: true, steer: true, cancel: true, readResource: true, interactions: { question: true, planApproval: true, toolApproval: true } },
  pendingInteractions: [], runtimeInfo: { providerId: 'codex', sessionId: 'session-1', status: 'idle' as const },
};
const head = (sequence: number): JournalPublishEntry => ({ sequence, op: 'head', head: { snapshot, observedAt: sequence } });
const window = (sequence: number, items: JournalItemInput[]): JournalPublishEntry => ({ sequence, op: 'window', items });

/** A store that records what every write carries, so a test can tell an item write from a meta write. */
function countingStore() {
  const memory = new MemoryJournalStore();
  const writes: Array<{ upsert: string[]; removed: string[]; replaced: boolean }> = [];
  const store: JournalStore = {
    load: key => memory.load(key),
    apply: changes => { writes.push({ upsert: changes.upsert.map(item => item.itemKey), removed: changes.removed, replaced: changes.replaced }); return memory.apply(changes); },
    delete: key => memory.delete(key), catalog: memory.catalog,
  };
  return { store, writes, memory };
}

function fixture(options: Partial<Omit<HostJournalsOptions, 'store'>> = {}) {
  const counted = countingStore();
  return { ...counted, journals: createHostJournals({ ...options, store: counted.store }) };
}
const open = (journals: HostJournals, publisherId = 'controller-1') => journals.open(HOST, SESSION, publisherId, {}) as Promise<JournalOpened>;
const keys = async (memory: MemoryJournalStore) => (await memory.load(KEY))!.items.map(item => item.itemKey);

describe('a window published to a journal', () => {
  it('writes no item, epoch or sequence for the same window after any number of reopens, and tells subscribers only the head', async () => {
    const { journals, writes, memory } = fixture();
    const background = { id: 'bg-1', kind: 'review' as const, status: 'visible' as const };
    const withBackground = [{ row: { ...rowOf('a', 'a'), item: { ...rowOf('a', 'a').item, background } }, digest: done('a').digest }, done('b')];
    const binding: ResourceBinding = { locator: 'file:a', resourceId: 'r1', status: 'available' };
    let first = await open(journals);
    let result = await journals.publish(HOST, SESSION, first.generation, [window(1, withBackground), head(2)]);
    expect(result.window).toMatchObject({ outcome: 'replaced' });
    const epoch = result.cursor!.epoch;
    const baseline = writes.length;
    let sequence = 3;
    for (let reopen = 0; reopen < 5; reopen += 1) {
      first = await open(journals);
      sequence = first.watermark + 1;
      result = await journals.publish(HOST, SESSION, first.generation, [
        window(sequence, withBackground),
        { sequence: sequence + 1, op: 'outcome', providerId: 'codex', turnId: 'turn-1', background, occurredAt: 5 },
        { sequence: sequence + 2, op: 'rebind', itemKey: 'a', previous: binding, replacement: binding },
        head(sequence + 3),
      ]);
      expect(result.refusal).toBeUndefined();
      expect(result.window).toMatchObject({ outcome: 'unchanged' });
      expect(result.events.map(event => event.kind)).toEqual(['head']);
      expect(result.cursor?.epoch).toBe(epoch);
    }
    for (const write of writes.slice(baseline)) expect(write).toEqual({ upsert: [], removed: [], replaced: false });
    expect(await keys(memory)).toEqual(['a', 'b']);
  });

  it('appends the items a window adds and tells subscribers one row each', async () => {
    const { journals } = fixture();
    let opened = await open(journals);
    await journals.publish(HOST, SESSION, opened.generation, [window(1, [done('a')]), head(2)]);
    opened = await open(journals);
    const result = await journals.publish(HOST, SESSION, opened.generation, [window(opened.watermark + 1, [done('a'), done('b'), done('c')])]);
    expect(result.window).toMatchObject({ outcome: 'appended' });
    expect(result.events.map(event => event.kind)).toEqual(['row', 'row']);
    expect(result.cursor?.seq).toBe(3);
  });

  it('replaces for a changed digest, carries a live-only item and tells subscribers about the new epoch', async () => {
    const { journals, memory } = fixture();
    let opened = await open(journals);
    await journals.publish(HOST, SESSION, opened.generation, [window(1, [done('a'), liveItem('l'), done('b')])]);
    opened = await open(journals);
    const result = await journals.publish(HOST, SESSION, opened.generation, [window(opened.watermark + 1, [done('a', 'rewritten'), done('b')])]);
    expect(result.window).toMatchObject({ outcome: 'replaced' });
    expect(result.events.map(event => event.kind)).toEqual(['replaced']);
    expect(await keys(memory)).toEqual(['a', 'l', 'b']);
  });

  it('admits a window whole when the session has room for it, and appends an extension after evicting bodies for it', async () => {
    const items = ['a', 'b', 'c', 'd'].map((key, at) => doneCall(key, key.repeat(400), { turnId: `turn-${at}` }));
    const { journals, memory } = fixture({ limits: { sessionBytes: 3600 }, retention: { turns: 1, minItems: 0 } });
    let opened = await open(journals);
    expect((await journals.publish(HOST, SESSION, opened.generation, [window(1, items.slice(0, 3))])).window).toMatchObject({ outcome: 'replaced' });
    opened = await open(journals);
    const grown = await journals.publish(HOST, SESSION, opened.generation, [window(opened.watermark + 1, items)]);
    expect(grown.refusal).toBeUndefined();
    expect(grown.window).toMatchObject({ outcome: 'appended' });
    expect(await keys(memory)).toEqual(['a', 'b', 'c', 'd']);
    const bodies = (await memory.load(KEY))!.items.map(item => item.body !== null && item.detail === undefined);
    expect(bodies.at(-1)).toBe(true);
    expect(bodies.filter(Boolean).length).toBeLessThan(4);
  });

  it('refuses a window that the room cannot hold whole, and leaves the journal incomplete and out of serving instead of keeping part of it', async () => {
    const items = ['a', 'b', 'c', 'd'].map(key => done(key, key.repeat(400)));
    const { journals, memory } = fixture({ limits: { sessionBytes: 2600 } });
    const opened = await open(journals);
    await journals.publish(HOST, SESSION, opened.generation, [window(1, items.slice(0, 2)), head(2)]);
    expect(journals.served(HOST, SESSION)).toBe(true);
    const rewritten = [done('a', 'rewritten'.repeat(60)), ...items.slice(1)];
    const refused = await journals.publish(HOST, SESSION, opened.generation, [window(3, rewritten)]);
    expect(refused.refusal).toMatchObject({ reason: 'quota_exceeded', sequence: 3 });
    expect(refused).toMatchObject({ unserved: true, hasHead: false });
    expect(journals.served(HOST, SESSION)).toBe(false);
    expect((await memory.load(KEY))!.meta.incomplete).toBe(true);
    expect(await keys(memory)).toEqual(['a', 'b']);
    expect((await memory.load(KEY))!.items.every(item => item.body === null)).toBe(true);
  });

  it('refuses the window of a Host whose other sessions fill its budget, and serves nothing from the session', async () => {
    const { journals, memory } = fixture({ limits: { hostBytes: 5000 } });
    const other = await journals.open(HOST, 'codex:other', 'controller-1', {}) as JournalOpened;
    await journals.publish(HOST, 'codex:other', other.generation, [{ sequence: 1, op: 'append', row: { ...rowOf('big', 'x'.repeat(3500)), turnId: 'turn-9' } }]);
    const opened = await open(journals);
    const refused = await journals.publish(HOST, SESSION, opened.generation, [window(1, ['a', 'b', 'c'].map(key => done(key, key.repeat(600)))), head(2)]);
    expect(refused.refusal).toMatchObject({ reason: 'quota_exceeded', sequence: 1 });
    expect(refused.hasHead).toBe(false);
    expect(journals.served(HOST, SESSION)).toBe(false);
    expect(await keys(memory)).toEqual([]);
    const again = await open(journals);
    const retried = await journals.publish(HOST, SESSION, again.generation, [window(1, ['a', 'b', 'c'].map(key => done(key, key.repeat(600)))), head(2)]);
    expect(retried.refusal).toMatchObject({ reason: 'quota_exceeded' });
    expect(journals.served(HOST, SESSION)).toBe(false);
  });

  it('leaves a window the journal already holds unchanged and served when other sessions fill the Host and bodies were evicted', async () => {
    const { journals, memory } = fixture({ limits: { hostBytes: 8000 }, retention: { turns: 1, minItems: 0 } });
    const items = ['a', 'b', 'c'].map((key, at) => doneCall(key, key.repeat(800), { turnId: `turn-${at}` }));
    let opened = await open(journals);
    await journals.publish(HOST, SESSION, opened.generation, [window(1, items), head(2)]);
    expect((await memory.load(KEY))!.items.map(item => item.body !== null && item.detail === undefined)).toEqual([false, false, true]);
    const other = await journals.open(HOST, 'codex:other', 'controller-1', {}) as JournalOpened;
    expect((await journals.publish(HOST, 'codex:other', other.generation, [{ sequence: 1, op: 'append', row: { ...rowOf('big', 'x'.repeat(4500)), turnId: 'turn-9' } }])).refusal).toBeUndefined();
    opened = await open(journals);
    const again = await journals.publish(HOST, SESSION, opened.generation, [window(opened.watermark + 1, items), head(opened.watermark + 2)]);
    expect(again.refusal).toBeUndefined();
    expect(again.window).toMatchObject({ outcome: 'unchanged' });
    expect(again.hasHead).toBe(true);
    expect(journals.served(HOST, SESSION)).toBe(true);
  });

  it('drops an open live-only item over the byte cap when the window is admitted, so the session settles instead of staying refused', async () => {
    const { journals, memory } = fixture({ limits: { sessionBytes: 40_000 } });
    const opened = await open(journals);
    const first = await journals.publish(HOST, SESSION, opened.generation, [{ sequence: 1, op: 'append', row: { ...rowOf('l', 'l'.repeat(36_000)), liveOnly: true } }]);
    expect(first.refusal).toBeUndefined();
    const result = await journals.publish(HOST, SESSION, opened.generation, [window(2, [done('a', 'a'.repeat(6000)), done('b', 'b'.repeat(6000))]), head(3)]);
    expect(result.refusal).toBeUndefined();
    expect(result.hasHead).toBe(true);
    expect(await keys(memory)).toEqual(['a', 'b']);
  });

  it('keeps an incomplete journal incomplete and unserved across a Relay restart', async () => {
    const { journals, store, memory } = fixture({ limits: { sessionBytes: 3000 } });
    const opened = await open(journals);
    await journals.publish(HOST, SESSION, opened.generation, [window(1, [done('a')]), head(2)]);
    expect((await journals.publish(HOST, SESSION, opened.generation, [{ sequence: 3, op: 'append', row: rowOf('big', 'x'.repeat(4500)) }])).refusal).toMatchObject({ reason: 'quota_exceeded' });
    const restarted = createHostJournals({ store });
    expect(await restarted.servedSessions(HOST)).toEqual([]);
    expect((await memory.catalog.list(`${HOST}:`)).map(entry => entry.hasHead)).toEqual([false]);
    expect((await memory.load(KEY))!.meta.incomplete).toBe(true);
    const again = await restarted.open(HOST, SESSION, 'controller-1', {}) as JournalOpened;
    expect((await restarted.publish(HOST, SESSION, again.generation, [head(again.watermark + 1)])).refusal).toMatchObject({ reason: 'incomplete' });
  });

  it('refuses a live row too large for the room without emptying the journal, and the next window rebuilds it whole', async () => {
    const { journals, memory } = fixture({ limits: { sessionBytes: 4000 } });
    const opened = await open(journals);
    await journals.publish(HOST, SESSION, opened.generation, [window(1, [done('a'), done('b')]), head(2)]);
    const refused = await journals.publish(HOST, SESSION, opened.generation, [{ sequence: 3, op: 'append', row: rowOf('huge', 'x'.repeat(6000)) }]);
    expect(refused.refusal).toMatchObject({ reason: 'quota_exceeded', sequence: 3 });
    expect(journals.served(HOST, SESSION)).toBe(false);
    expect(await keys(memory)).toEqual(['a', 'b']);
    const recovered = await journals.publish(HOST, SESSION, opened.generation, [window(3, [done('a'), done('b'), done('c')]), head(4)]);
    expect(recovered.refusal).toBeUndefined();
    expect(recovered.window).toMatchObject({ outcome: 'replaced' });
    expect(recovered.hasHead).toBe(true);
    expect(await keys(memory)).toEqual(['a', 'b', 'c']);
  });

  it('caps the live-only items by bytes so that a window always fits beside them', async () => {
    const { journals, memory } = fixture({ limits: { sessionBytes: 6000 } });
    const opened = await open(journals);
    const live = (key: string) => ({ row: { ...rowOf(key, key.repeat(900)), liveOnly: true } });
    let dropped = 0;
    for (const [at, key] of ['l1', 'l2', 'l3', 'l4', 'l5'].entries()) {
      const result = await journals.publish(HOST, SESSION, opened.generation, [
        { sequence: at * 2 + 1, op: 'append', row: live(key).row }, { sequence: at * 2 + 2, op: 'complete', itemKey: key, digest: `digest-${key}` },
      ]);
      expect(result.refusal).toBeUndefined();
      dropped += result.droppedLiveOnly ? 1 : 0;
    }
    expect(dropped).toBeGreaterThan(0);
    const kept = await keys(memory);
    expect(kept.length).toBeLessThan(5);
    expect(kept.at(-1)).toBe('l5');
    const fits = await journals.publish(HOST, SESSION, opened.generation, [window(11, [done('a', 'a'.repeat(1200)), done('b', 'b'.repeat(1200))])]);
    expect(fits.refusal).toBeUndefined();
    expect(await keys(memory)).toEqual([...kept, 'a', 'b']);
  });

  it('marks the journal incomplete when a live append is refused for quota, and a window from the same generation recovers it', async () => {
    const { journals, memory } = fixture({ limits: { sessionBytes: 3000 } });
    const opened = await open(journals);
    await journals.publish(HOST, SESSION, opened.generation, [window(1, [done('a')]), head(2)]);
    const refused = await journals.publish(HOST, SESSION, opened.generation, [{ sequence: 3, op: 'append', row: rowOf('big', 'x'.repeat(4500)) }]);
    expect(refused.refusal).toMatchObject({ reason: 'quota_exceeded', sequence: 3 });
    expect(refused.unserved).toBe(true);
    const later = await journals.publish(HOST, SESSION, opened.generation, [{ sequence: 3, op: 'append', row: rowOf('next', 'next') }]);
    expect(later.refusal).toMatchObject({ reason: 'incomplete' });
    const recovered = await journals.publish(HOST, SESSION, opened.generation, [window(3, [done('a'), done('next')]), head(4)]);
    expect(recovered.refusal).toBeUndefined();
    expect(recovered.window?.outcome).toBe('replaced');
    expect(recovered.hasHead).toBe(true);
    expect(await keys(memory)).toEqual(['a', 'next']);
    const live = await journals.publish(HOST, SESSION, opened.generation, [{ sequence: 5, op: 'append', row: rowOf('after', 'after') }]);
    expect(live.refusal).toBeUndefined();
  });

  it('refuses a prepend that passes the quota alone: the head stays, nothing is replaced, live rows continue and a rebind is never refused', async () => {
    const { journals, memory } = fixture({ limits: { sessionBytes: 4000 } });
    const opened = await open(journals);
    const binding: ResourceBinding = { locator: 'file:a', resourceId: 'r1', status: 'pending' };
    const settled: ResourceBinding = { ...binding, status: 'available', resourceId: 'r2' };
    const settledEpoch = (await journals.publish(HOST, SESSION, opened.generation, [window(1, [done('a', 'a', { resources: [binding] })]), head(2)])).cursor!.epoch;
    const refused = await journals.publish(HOST, SESSION, opened.generation, [{ sequence: 3, op: 'prepend', items: [done('old', 'o'.repeat(6000))] }]);
    expect(refused.refusal).toMatchObject({ reason: 'quota_exceeded', sequence: 3 });
    expect(refused.prependRefused).toBe(true);
    expect(refused.unserved).toBeUndefined();
    expect(refused.hasHead).toBe(true);
    expect(refused.cursor!.epoch).toBe(settledEpoch);
    expect(await keys(memory)).toEqual(['a']);
    const next = await journals.publish(HOST, SESSION, opened.generation, [
      { sequence: 3, op: 'append', row: rowOf('b', 'live') },
      { sequence: 4, op: 'rebind', itemKey: 'a', previous: binding, replacement: settled },
    ]);
    expect(next.refusal).toBeUndefined();
    expect(next.events.map(event => event.kind)).toEqual(['row', 'rebound']);
    expect((await memory.load(KEY))!.meta.incomplete).toBeUndefined();
  });

  it('reports the journal\'s oldest item that is not live-only', async () => {
    const { journals } = fixture();
    expect(await journals.status(HOST, SESSION)).toBeUndefined();
    const opened = await open(journals);
    expect((await journals.status(HOST, SESSION))?.oldestItemKey).toBeUndefined();
    await journals.publish(HOST, SESSION, opened.generation, [window(1, [liveItem('l'), done('a'), done('b')])]);
    expect((await journals.status(HOST, SESSION))?.oldestItemKey).toBe('a');
    await journals.publish(HOST, SESSION, opened.generation, [{ sequence: 2, op: 'prepend', items: [done('older')] }]);
    expect((await journals.status(HOST, SESSION))?.oldestItemKey).toBe('older');
  });
});

describe('the Relay\'s diagnostics for a window', () => {
  function connected() {
    const { journals } = fixture({ limits: { sessionBytes: 3000 } });
    const events: Array<{ event: string; details?: Record<string, unknown> }> = [];
    const sent: Array<{ type: string; requestId?: string }> = [];
    const connection = createJournalConnection({
      hostId: HOST, journals, current: () => true, send: message => sent.push(message as { type: string; requestId?: string }),
      diagnostic: (event, details) => events.push({ event, ...(details ? { details } : {}) }),
      scheduler: { setTimeout: () => 0, clearTimeout: () => undefined },
    });
    const wire = (fields: Record<string, unknown>) => {
      const decoded = decodeRemoteHostUplinkMessage(JSON.stringify({ uplinkVersion: 2, ...fields }));
      if (decoded.status !== 'ok' || !isJournalHostMessage(decoded.value)) throw new Error('Not a journal message from the Host.');
      return decoded.value;
    };
    const send = async (sequence: number, items: JournalItemInput[]) => connection.receive(wire({ type: 'journal_publish', sessionKey: SESSION, generation: 1, entries: [window(sequence, items)] }));
    return { connection, events, sent, wire, send, journals };
  }
  const reasons = (events: Array<{ details?: Record<string, unknown> }>) => events.map(({ details }) => details?.reason);

  it('tells every outcome of a window with its reason and size, and no content', async () => {
    const { connection, events, wire, send } = connected();
    await connection.receive(wire({ type: 'journal_open', requestId: 'open-1', sessionKey: SESSION, publisherId: 'controller-1' }));
    await send(1, [done('a')]);
    await send(2, [done('a')]);
    await send(3, [done('a'), done('b')]);
    await send(4, [done('c', 'rewritten')]);
    await send(5, [{ row: rowOf('c', 'rewritten') }, done('d')]);
    await send(6, [done('c', 'rewritten'), done('d')]);
    expect(reasons(events)).toEqual(['new', 'unchanged', 'appended', 'changed', 'open_item', 'open_item']);
    expect(events.every(({ event, details }) => event === 'journal_window' && details?.agentId === SESSION && Number.isSafeInteger(details.bytes) && (details.bytes as number) > 0)).toBe(true);
    expect(JSON.stringify(events)).not.toContain('rewritten');
  });

  it('tells a complete item that differs as changed, and a requested fill or older read as one request each', async () => {
    const { connection, events, sent, wire, send } = connected();
    await connection.receive(wire({ type: 'journal_open', requestId: 'open-1', sessionKey: SESSION, publisherId: 'controller-1' }));
    await send(1, [done('a'), done('b')]);
    await send(2, [done('a', 'edited'), done('b')]);
    expect(reasons(events)).toEqual(['new', 'changed']);
    events.length = 0;
    void connection.requestFill(SESSION, ['a']).catch(() => undefined);
    void connection.requestOlder(SESSION, 10, 'a').catch(() => undefined);
    expect(events).toEqual([{ event: 'journal_request', details: { agentId: SESSION, reason: 'fill' } }, { event: 'journal_request', details: { agentId: SESSION, reason: 'older' } }]);
    expect(sent.map(message => message.type)).toEqual(expect.arrayContaining(['journal_fill_request', 'journal_older_request']));
  });
});
