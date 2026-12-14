import { itemDigest, type JournalChanges, type SessionJournal } from '@orchardworks/agent-remote-journal';
import { afterEach, describe, expect, it } from 'vitest';

import { groupItems, mergedRow } from './journal-items.js';
import { createJournalPublisher, type JournalPublisher } from './journal-publisher.js';
import { relayLoopback } from '../test-utils/journal-relay-loopback.js';
import { attachScripted, boundary, driver, item, ScriptedSession, virtualClock } from '../test-utils/journal-scripted-session.js';

const clock = virtualClock();
const { settle, until } = driver(clock);
const closers: Array<() => void> = [];
afterEach(() => { for (const close of closers.splice(0)) close(); });
const SESSION = 'fake:thread-1';
const limits = { batchWindowMs: 5, backoffBaseMs: 5, backoffMaxMs: 20, responseTimeoutMs: 10_000 };

function start(relay: ReturnType<typeof relayLoopback>, publisherId?: string, extra: Partial<typeof limits> = {}, diagnostics: Array<{ event: string }> = []): JournalPublisher {
  const publisher = createJournalPublisher({ providers: () => ['fake'], scheduler: clock, now: clock.now, limits: { ...limits, ...extra }, diagnostic: entry => diagnostics.push(entry), ...(publisherId ? { publisherId } : {}) });
  closers.push(() => publisher.close());
  relay.connect(publisher);
  return publisher;
}

type Observation = ReturnType<typeof item>;
async function follow(publisher: JournalPublisher, history: Observation[], older?: Array<{ observations: Observation[]; nextCursor?: string }>) {
  const session = new ScriptedSession('fake', 'thread-1', [...history, boundary(older ? 'older-1' : undefined)], older);
  const manager = await attachScripted(session);
  closers.push(() => { void manager.close(); });
  publisher.attach({ agentId: 'agent-1', providerId: 'fake', nativeSessionId: 'thread-1', source: manager });
  return { session, manager };
}

const texts = async (relay: ReturnType<typeof relayLoopback>, sessionKey = SESSION) => {
  const journal = await relay.journal(sessionKey);
  const page = journal?.page({ requestId: 'r', agentId: 'agent', direction: 'tail', limit: 500 }, { olderBeyondJournal: false });
  return page?.kind === 'page' ? page.page.payload.entries.map(entry => 'text' in entry.item ? entry.item.text : '') : undefined;
};

/** What a Relay restart keeps: the journal's state, in a store of a new Relay. */
async function carryOver(from: SessionJournal, to: ReturnType<typeof relayLoopback>): Promise<void> {
  const changes: JournalChanges = { meta: from.state().meta, upsert: from.state().items, removed: [], replaced: true, bytes: 0 };
  await to.store.apply(changes);
}

describe('the publisher against the Relay\'s journal service', () => {
  it('builds the journal of a session from its history, with digests, a head and its epoch', async () => {
    const relay = relayLoopback(clock);
    const publisher = start(relay);
    await follow(publisher, [item('history', 'm1', 'Hello'), item('history', 'm2', 'World')]);
    await until(async () => (await relay.journal(SESSION))?.head !== undefined, 'the head');
    const journal = (await relay.journal(SESSION))!;
    expect(await texts(relay)).toEqual(['Hello', 'World']);
    expect(journal.state().items.map(value => [value.itemKey, value.state, typeof value.digest])).toEqual([['m1', 'complete', 'string'], ['m2', 'complete', 'string']]);
    expect(journal.head?.snapshot.id).toBe('agent-1');
  });

  it('serves the tail of a session the Host holds whole with nothing older above it, and one with older native pages with more (N22)', async () => {
    const tail = { requestId: 'r', agentId: 'agent', direction: 'tail' as const, limit: 50 };
    const olderOf = async (relay: ReturnType<typeof relayLoopback>) => {
      const page = (await relay.journal(SESSION))?.page(tail, { olderBeyondJournal: true });
      return page?.kind === 'page' ? page.page.payload.hasOlder : undefined;
    };
    const whole = relayLoopback(clock, { historyStart: true });
    await follow(start(whole), [item('history', 'm1', 'Hello'), item('history', 'm2', 'World')]);
    await until(async () => (await whole.journal(SESSION))?.head !== undefined, 'the head');
    expect(await olderOf(whole)).toBe(false);
    const longer = relayLoopback(clock, { historyStart: true });
    await follow(start(longer), [item('history', 'm2', 'World')], [{ observations: [item('history', 'm1', 'Hello')] }]);
    await until(async () => (await longer.journal(SESSION))?.head !== undefined, 'the head');
    expect(await olderOf(longer)).toBe(true);
  });

  it('keeps the epoch and every row across a Controller restart, and publishes nothing for an unchanged session', async () => {
    const relay = relayLoopback(clock);
    const first = start(relay, 'controller-before');
    const run = await follow(first, [item('history', 'm1', 'Hello'), item('history', 'm2', 'World')]);
    await until(async () => (await relay.journal(SESSION))?.head !== undefined, 'the head');
    run.session.push(item('live', 'a', 'Wor', { completes: false }));
    run.session.push(item('live', 'a', 'ld', { completes: true }));
    await until(async () => (await texts(relay))?.length === 3, 'the live item');
    await settle(20);
    const before = (await relay.journal(SESSION))!;
    first.close();
    relay.disconnect();
    await run.manager.close();

    const restarted = relayLoopback(clock);
    await carryOver(before, restarted);
    const second = start(restarted, 'controller-after');
    const reopened = await follow(second, [item('history', 'm1', 'Hello'), item('history', 'm2', 'World'), item('history', 'a', 'World')]);
    await until(async () => ((await restarted.journal(SESSION))?.publisher?.publisherId) === 'controller-after' && (await restarted.journal(SESSION))?.head !== undefined, 'the reconcile');
    await settle(50);
    const after = (await restarted.journal(SESSION))!;
    expect(after.epoch).toBe(before.epoch);
    expect(after.state().items.map(value => [value.itemKey, value.seqStart])).toEqual(before.state().items.map(value => [value.itemKey, value.seqStart]));
    expect(restarted.published.flatMap(({ result }) => result.events.filter(event => event.kind === 'row' || event.kind === 'replaced'))).toEqual([]);
    expect(await texts(restarted)).toEqual(['Hello', 'World', 'World']);
    await reopened.manager.close();
  });

  it('starts a new epoch only when native history was rewritten, carrying its live-only items over', async () => {
    const relay = relayLoopback(clock);
    const first = start(relay);
    const run = await follow(first, [item('history', 'm1', 'Hello'), item('history', 'm2', 'World'), item('history', 'm3', 'Again')]);
    run.session.push(item('live', 'question', 'Which one?', { completes: true, liveOnly: true }));
    await until(async () => (await texts(relay))?.length === 4, 'the live-only item');
    await settle(20);
    const old = (await relay.journal(SESSION))!;
    first.close();
    relay.disconnect();
    await run.manager.close();
    const next = relayLoopback(clock);
    await carryOver(old, next);
    const second = start(next, 'controller-2');
    await follow(second, [item('history', 'm1', 'Hello'), item('history', 'm3', 'Again')]);
    await until(async () => (await next.journal(SESSION))!.epoch !== old.epoch, 'the replacement');
    await until(async () => (await texts(next))?.length === 3, 'the new epoch');
    expect(await texts(next)).toEqual(['Hello', 'Again', 'Which one?']);
  });

  it('answers the Relay\'s request for older history with a prepend, and for evicted bodies with a fill', async () => {
    const relay = relayLoopback(clock);
    const publisher = start(relay);
    await follow(publisher, [item('history', 'm3', 'Three'), item('history', 'm4', 'Four')], [{ observations: [item('history', 'm1', 'One'), item('history', 'm2', 'Two')] }]);
    await until(async () => (await relay.journal(SESSION))?.head !== undefined, 'the head');
    await settle(30);
    expect(await relay.connection.requestOlder(SESSION, 10, 'm3')).toEqual({ olderAvailable: false });
    expect(await texts(relay)).toEqual(['One', 'Two', 'Three', 'Four']);
    const journal = (await relay.journal(SESSION))!;
    expect(journal.state().items.map(value => value.seqStart)).toEqual([-1, 0, 1, 2]);
    const digest = journal.state().items[0]!.digest;
    expect(digest).toBe(await itemDigest(mergedRow(groupItems([{ epoch: 'e', seq: 1, providerId: 'fake', sourceKey: 's', occurredAt: 1, timestamp: new Date(1).toISOString(), turnId: 'turn-1', item: { type: 'assistant_message', text: 'One', messageId: 'm1' }, resources: [], identity: { key: 'm1', completes: true } }])[0]!).item));
    expect(await relay.connection.requestFill(SESSION, ['m3', 'm4'])).toMatchObject({ filled: ['m3', 'm4'] });
  });

  it('keeps the id of an image across a Controller restart, so the journal\'s row still names a resource that can be read', async () => {
    const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aOioAAAAASUVORK5CYII=', 'base64'));
    const withImage = () => item('history', 'm1', 'See ![shot](shot.png)');
    const resourceOf = async (relay: ReturnType<typeof relayLoopback>) => (await relay.journal(SESSION))?.state().items[0]?.body?.resources[0];
    const relay = relayLoopback(clock);
    const first = start(relay, 'controller-before');
    const session = new ScriptedSession('fake', 'thread-1', [withImage(), boundary()], undefined, { 'shot.png': png });
    const manager = await attachScripted(session, 'agent-1', { resourceIdKey: 'controller-secret' });
    first.attach({ agentId: 'agent-1', providerId: 'fake', nativeSessionId: 'thread-1', source: manager });
    await until(async () => (await resourceOf(relay))?.status === 'available', 'the image to settle in the journal');
    const settled = (await resourceOf(relay))!;
    expect(settled.resourceId).toMatch(/^rid_/);
    const before = (await relay.journal(SESSION))!;
    first.close();
    relay.disconnect();
    await manager.close();

    const next = relayLoopback(clock);
    await carryOver(before, next);
    const second = start(next, 'controller-after');
    const reopened = new ScriptedSession('fake', 'thread-1', [withImage(), boundary()], undefined, { 'shot.png': png });
    const again = await attachScripted(reopened, 'agent-1', { resourceIdKey: 'controller-secret' });
    second.attach({ agentId: 'agent-1', providerId: 'fake', nativeSessionId: 'thread-1', source: again });
    await until(async () => ((await next.journal(SESSION))?.publisher?.publisherId) === 'controller-after' && (await next.journal(SESSION))?.head !== undefined, 'the reconcile');
    await settle(100);
    expect(await resourceOf(next)).toEqual(settled);
    expect(again.timelineRows()[0]!.resources[0]).toEqual(settled);
    expect((await again.readResource('r', settled.resourceId)).payload.state).toMatchObject({ status: 'available', mediaType: 'image/png' });
    expect(next.published.flatMap(({ result }) => result.events.filter(event => event.kind === 'row' || event.kind === 'replaced'))).toEqual([]);
    await again.close();
  });

  it('serves the attention cursor in the journal\'s epoch and sequence, as the item the Controller\'s cursor points at', async () => {
    const relay = relayLoopback(clock);
    const publisher = start(relay);
    const { session } = await follow(publisher, [item('history', 'm1', 'Hello'), item('history', 'm2', 'World')]);
    await until(async () => (await relay.journal(SESSION))?.head !== undefined, 'the head');
    session.push({ type: 'observation', sourceKey: 'bg-1', occurredAt: 6, delivery: 'live', event: { type: 'background_activity_updated', provider: 'fake', background: { id: 'review-1', kind: 'review', status: 'visible' } } });
    await until(async () => (await relay.journal(SESSION))?.head?.snapshot.attention?.background !== undefined, 'a head with attention');
    const journal = (await relay.journal(SESSION))!;
    expect(journal.head?.snapshot.attention).toEqual({ cursor: { epoch: journal.epoch, seq: 2 }, background: { id: 'review-1', kind: 'review', status: 'visible' } });
  });

  it('unserves a session whose provider broke the identity contract, so the Relay stops serving its journal', async () => {
    const relay = relayLoopback(clock);
    const publisher = start(relay);
    const { session } = await follow(publisher, [item('history', 'm1', 'Hello')]);
    await until(async () => (await relay.journal(SESSION))?.head !== undefined, 'the head');
    session.push({ ...item('live', 'm2', 'No identity', { completes: true }), itemIdentity: undefined });
    await until(async () => (await relay.journal(SESSION))?.head === undefined, 'the head to be cleared');
    expect(relay.published.some(({ result }) => result.unserved === true)).toBe(true);
  });

  const opensOf = (relay: ReturnType<typeof relayLoopback>) => relay.fromPublisher.filter(message => message.type === 'journal_open');
  const sequencesContiguous = async (relay: ReturnType<typeof relayLoopback>) => {
    const journal = (await relay.journal(SESSION))!;
    const seqs = journal.state().items.map(value => value.seqStart);
    return seqs.every((value, at) => at === 0 || value === seqs[at - 1]! + 1);
  };

  it('keeps the journal as it was across a reconnect, with nothing duplicated and the epoch kept', async () => {
    const first = relayLoopback(clock);
    const publisher = start(first, 'controller-1');
    const run = await follow(publisher, [item('history', 'm1', 'Hello'), item('history', 'm2', 'World')]);
    await until(async () => (await first.journal(SESSION))?.head !== undefined, 'the head');
    run.session.push(item('live', 'a', 'Live', { completes: true }));
    await until(async () => (await texts(first))?.length === 3, 'the live item');
    await settle(40);
    const before = (await first.journal(SESSION))!;
    first.disconnect();
    run.session.push(item('live', 'b', 'While away', { completes: true }));
    await settle(40);

    const again = relayLoopback(clock, { store: first.store });
    again.connect(publisher);
    await until(async () => (await texts(again))?.includes('While away') === true, 'the row published while the connection was away');
    await settle(40);
    const after = (await again.journal(SESSION))!;
    expect(after.epoch).toBe(before.epoch);
    expect(await texts(again)).toEqual(['Hello', 'World', 'Live', 'While away']);
    expect(new Set(after.state().items.map(value => value.itemKey)).size).toBe(after.state().items.length);
    expect(again.published.flatMap(({ result }) => result.events.filter(event => event.kind === 'replaced'))).toEqual([]);
    expect(await sequencesContiguous(again)).toBe(true);
  });

  it('ends with the settled binding in the journal\'s row when the connection dropped inside the batch window that carried it', async () => {
    const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aOioAAAAASUVORK5CYII=', 'base64'));
    const first = relayLoopback(clock);
    const publisher = start(first, 'controller-1', { batchWindowMs: 500 });
    let open!: () => void;
    const gate = new Promise<void>(resolve => { open = resolve; });
    const session = new ScriptedSession('fake', 'thread-1', [item('history', 'm1', 'Hello'), boundary()], undefined, { 'shot.png': png }, gate);
    const manager = await attachScripted(session, 'agent-1', { resourceIdKey: 'controller-secret' });
    closers.push(() => { void manager.close(); });
    publisher.attach({ agentId: 'agent-1', providerId: 'fake', nativeSessionId: 'thread-1', source: manager });
    await until(async () => (await first.journal(SESSION))?.head !== undefined, 'the head');
    await settle(30);
    session.push(item('live', 'a', 'Here ![shot](shot.png)', { completes: true }));
    const rowOf = async (relay: ReturnType<typeof relayLoopback>) => (await relay.journal(SESSION))?.state().items.find(value => value.itemKey === 'a')?.body?.resources[0];
    await until(async () => (await rowOf(first)) !== undefined, 'the item with its image');
    expect((await rowOf(first))!.status).toBe('pending');
    open();
    for (let at = 0; at < 50 && !manager.timelineRows().some(row => row.resources.some(binding => binding.status === 'available')); at += 1) await new Promise<void>(resolve => setImmediate(resolve));
    const settled = manager.timelineRows().flatMap(row => row.resources).find(binding => binding.status === 'available')!;
    expect(settled).toBeDefined();
    first.disconnect();
    const again = relayLoopback(clock, { store: first.store });
    again.connect(publisher);
    await until(async () => (await rowOf(again))?.status === 'available', 'the settled binding in the journal');
    expect(await rowOf(again)).toEqual(settled);
  });

  const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aOioAAAAASUVORK5CYII=', 'base64'));
  const imageRow = async (relay: ReturnType<typeof relayLoopback>, key: string) => (await relay.journal(SESSION))?.state().items.find(value => value.itemKey === key)?.body?.resources[0];
  const settledOf = (manager: Awaited<ReturnType<typeof attachScripted>>) => manager.timelineRows().flatMap(row => row.resources).find(binding => binding.status === 'available');

  it('ends with the settled id in a row that older history prepended, when the image settled just after the timeline was read', async () => {
    const relay = relayLoopback(clock);
    const publisher = start(relay, 'controller-1');
    let open!: () => void;
    const gate = new Promise<void>(resolve => { open = resolve; });
    const session = new ScriptedSession('fake', 'thread-1', [item('history', 'm3', 'Three'), item('history', 'm4', 'Four'), boundary('older-1')],
      [{ observations: [item('history', 'm1', 'See ![shot](shot.png)')] }], { 'shot.png': png }, gate);
    const manager = await attachScripted(session, 'agent-1', { resourceIdKey: 'controller-secret' });
    closers.push(() => { void manager.close(); });
    let read = false;
    publisher.attach({ agentId: 'agent-1', providerId: 'fake', nativeSessionId: 'thread-1', source: {
      subscribeJournal: tap => manager.subscribeJournal(tap), itemRows: key => manager.itemRows(key), attentionItemKey: () => manager.attentionItemKey(),
      snapshot: () => manager.snapshot(), hasOlderHistory: () => manager.hasOlderHistory(), loadOlderHistory: () => manager.loadOlderHistory(),
      timelineRows: () => {
        const rows = manager.timelineRows();
        // The image settles right after the answer to the request read the timeline.
        if (!read && rows.some(row => row.identity?.key === 'm1')) { read = true; queueMicrotask(open); }
        return rows;
      },
    } });
    await until(async () => (await relay.journal(SESSION))?.head !== undefined, 'the head');
    await settle(30);
    await relay.connection.requestOlder(SESSION, 5, 'm3');
    await until(async () => (await imageRow(relay, 'm1')) !== undefined && settledOf(manager) !== undefined, 'the prepended row');
    await until(async () => (await imageRow(relay, 'm1'))?.status === 'available', 'the settled binding in the prepended row');
    expect(await imageRow(relay, 'm1')).toEqual(settledOf(manager));
  });

  describe('many sessions over one connection', () => {
    const SESSIONS = 12;
    const BUDGET_BYTES = 6000;
    /** A publisher whose writer is watched: the bytes of the entries of the publications the Relay has not yet acknowledged are what the uplink holds. */
    function watched(relay: ReturnType<typeof relayLoopback>) {
      const sent: Array<{ sessionKey: string; last: number; bytes: number }> = [];
      const unacknowledged = () => sent.filter(message => !relay.fromRelay.some(reply => reply.type === 'journal_ack' && reply.sessionKey === message.sessionKey && reply.watermark >= message.last));
      const peak = { bytes: 0 };
      const publisher = createJournalPublisher({ providers: () => ['fake'], scheduler: clock, now: clock.now, limits: { ...limits, inFlightBytes: BUDGET_BYTES } });
      closers.push(() => publisher.close());
      relay.connect(publisher);
      publisher.available({ send: json => {
        const message = JSON.parse(json);
        if (message.type === 'journal_publish') {
          sent.push({ sessionKey: message.sessionKey, last: message.entries.at(-1).sequence, bytes: Buffer.byteLength(JSON.stringify(message.entries)) });
          peak.bytes = Math.max(peak.bytes, unacknowledged().reduce((total, entry) => total + entry.bytes, 0));
        }
        relay.writer.send(json);
      } });
      return { publisher, sent, peak };
    }
    async function attachAll(publisher: JournalPublisher, text: string) {
      const sessions: ScriptedSession[] = [];
      for (let at = 1; at <= SESSIONS; at += 1) {
        const session = new ScriptedSession('fake', `thread-${at}`, [item('history', `m${at}`, text), boundary()]);
        const manager = await attachScripted(session, `agent-${at}`);
        closers.push(() => { void manager.close(); });
        publisher.attach({ agentId: `agent-${at}`, providerId: 'fake', nativeSessionId: `thread-${at}`, source: manager });
        sessions.push(session);
      }
      return sessions;
    }
    const keys = Array.from({ length: SESSIONS }, (_, at) => `fake:thread-${at + 1}`);
    const allServed = (relay: ReturnType<typeof relayLoopback>) => async () => (await Promise.all(keys.map(key => relay.journal(key)))).every(journal => journal?.head !== undefined);

    it('takes every session of a burst live, and never has more bytes in flight than the shared budget allows', async () => {
      const relay = relayLoopback(clock);
      const { publisher, peak } = watched(relay);
      await attachAll(publisher, 'y'.repeat(1500));
      await until(allServed(relay), 'every session to publish its head');
      expect(peak.bytes).toBeGreaterThan(0);
      expect(peak.bytes).toBeLessThanOrEqual(BUDGET_BYTES);
    });

    it('acknowledges the head of one session after at most one message of each other session, not after every message they have to send', async () => {
      const relay = relayLoopback(clock);
      const { publisher, sent } = watched(relay);
      const sessions = await attachAll(publisher, 'y'.repeat(800));
      await until(allServed(relay), 'every session to be live');
      await settle(30);
      const before = sent.length;
      for (const [at, session] of sessions.entries()) for (let row = 0; row < 3; row += 1) session.push(item('live', `live-${at}-${row}`, 'z'.repeat(1200), { completes: true }));
      sessions[SESSIONS - 1]!.push(item('live', 'last', 'Last', { completes: true }));
      await until(async () => (await texts(relay, keys[SESSIONS - 1]!))?.includes('Last') === true, 'the last session to publish its row');
      const own = sent.findIndex((message, at) => at >= before && message.sessionKey === keys[SESSIONS - 1]);
      expect(own).toBeGreaterThanOrEqual(0);
      const ahead = sent.slice(before, own).filter(message => message.sessionKey !== keys[SESSIONS - 1]);
      expect(ahead.length).toBeLessThanOrEqual(SESSIONS - 1);
    });
  });
});
