import { describe, expect, it } from 'vitest';

import { openJournal, PUBLISHER } from './journal.test-fixture.js';
import { MemoryJournalStore } from './journal-store.js';
import { SessionJournal } from './session-journal.js';
import { utf8ByteLength } from './utf8-size.js';
import type { JournalItemInput, JournalRowInput } from './types.js';
import { sequentialEpochs } from './testing.js';

const ROOM = 1_000_000;
const row = (key: string, text: string, extra: Partial<JournalRowInput> = {}): JournalRowInput => ({
  itemKey: key, providerId: 'codex', sourceKey: `source-${key}`, occurredAt: 1_725_000_000_000, turnId: 'turn-1',
  item: { type: 'assistant_message', text, messageId: key }, ...extra,
});
/** A complete item: its digest follows its text. */
const done = (key: string, text = key, extra: Partial<JournalRowInput> = {}): JournalItemInput => ({ row: row(key, text, extra), digest: `digest:${key}:${text}` });
const open = (key: string, text = key, extra: Partial<JournalRowInput> = {}): JournalItemInput => ({ row: row(key, text, extra) });
const live = (key: string): JournalItemInput => done(key, key, { liveOnly: true });
const size = (item: JournalItemInput): number => utf8ByteLength(JSON.stringify(item));

function seeded(window: readonly JournalItemInput[] = []) {
  const { journal, publish } = openJournal();
  const sync = (next: readonly JournalItemInput[], roomBytes = ROOM) => journal.sync(publish(), next, { roomBytes });
  if (window.length > 0) sync(window);
  journal.takeChanges();
  return { journal, publish, sync };
}
const keys = (journal: SessionJournal): string[] => journal.state().items.map(({ itemKey }) => itemKey);

describe('what sync decides', () => {
  it('builds an empty journal from the window as a replacement', () => {
    const { journal, sync } = seeded();
    expect(sync([done('a'), done('b')])).toMatchObject({ outcome: 'replaced' });
    expect(keys(journal)).toEqual(['a', 'b']);
  });

  it('leaves a journal that already holds the window as it is, and writes nothing but the watermark', () => {
    const { journal, sync } = seeded([done('a'), done('b')]);
    const epoch = journal.epoch;
    expect(sync([done('a'), done('b')])).toEqual({ outcome: 'unchanged' });
    expect(journal.epoch).toBe(epoch);
    const changes = journal.takeChanges();
    expect(changes).toMatchObject({ upsert: [], removed: [], replaced: false });
  });

  it('treats a publication that was already applied as unchanged, and a repeated key as an error', () => {
    const { journal, publish } = openJournal();
    const publication = publish();
    expect(journal.sync(publication, [done('a')], { roomBytes: ROOM }).outcome).toBe('replaced');
    expect(journal.sync(publication, [done('a'), done('b')], { roomBytes: ROOM })).toEqual({ outcome: 'unchanged' });
    expect(keys(journal)).toEqual(['a']);
    expect(() => journal.sync(publish(), [done('a'), done('a')], { roomBytes: ROOM })).toThrow(/Item a is repeated/);
  });

  it('appends the items a window adds at the end, one sequence each, and keeps the epoch', () => {
    const { journal, sync } = seeded([done('a')]);
    const epoch = journal.epoch;
    const result = sync([done('a'), done('b'), open('c')]);
    expect(result).toMatchObject({ outcome: 'appended' });
    if (result.outcome !== 'appended') throw new Error('expected an append');
    expect(result.rows.map(({ itemKey, seq, epoch: rowEpoch }) => [itemKey, seq, rowEpoch])).toEqual([['b', 2, epoch], ['c', 3, epoch]]);
    const items = journal.state().items;
    expect(items.map(({ itemKey, state }) => [itemKey, state])).toEqual([['a', 'complete'], ['b', 'complete'], ['c', 'open']]);
    expect(journal.epoch).toBe(epoch);
    expect(sync([done('a'), done('b'), open('c')])).toEqual({ outcome: 'unchanged' });
  });

});

describe('live-only items', () => {
  it('carries live-only items through a replacement', () => {
    const { journal, sync } = seeded([done('a'), live('l'), done('b')]);
    expect(sync([done('a', 'changed'), done('b')])).toMatchObject({ outcome: 'replaced' });
    expect(keys(journal)).toEqual(['a', 'l', 'b']);
    expect(journal.state().items[1]).toMatchObject({ itemKey: 'l', liveOnly: true });
  });

  it('replaces a live-only copy with the window item of the same key, keeping its alias, and is then stable', () => {
    const { journal, publish, sync } = seeded([{ row: row('u', 'ask', { item: { type: 'user_message', text: 'ask' }, liveOnly: true }), digest: 'du' }, done('b')]);
    journal.alias(publish(), 'u', 'client-1');
    const reread: JournalItemInput = { row: row('u', 'ask', { item: { type: 'user_message', text: 'ask' } }), digest: 'du' };
    expect(sync([reread, done('b')])).toMatchObject({ outcome: 'replaced' });
    const [user] = journal.state().items;
    expect(user).toMatchObject({ itemKey: 'u', liveOnly: false, clientMessageId: 'client-1' });
    expect(keys(journal)).toEqual(['u', 'b']);
    expect(sync([reread, done('b')])).toEqual({ outcome: 'unchanged' });
  });

  it('keeps the live-only mark of an item that completed while the Controller was away', () => {
    const { journal, sync } = seeded([open('l', 'part', { liveOnly: true })]);
    expect(sync([done('l', 'whole', { liveOnly: true })])).toMatchObject({ outcome: 'replaced' });
    expect(journal.state().items[0]).toMatchObject({ itemKey: 'l', liveOnly: true, state: 'complete' });
  });

  it('replaces without a duplicate when a carried live-only item is also at the end of the reread', () => {
    const { journal, sync } = seeded([done('a'), done('b')]);
    // Another window that lacks `a` puts a live-only `q` first; the reread then holds `q` at the end.
    const carried = seeded([live('q'), done('a'), done('b')]);
    expect(keys(carried.journal)).toEqual(['q', 'a', 'b']);
    expect(carried.sync([done('a'), done('b'), done('q')])).toMatchObject({ outcome: 'replaced' });
    expect(keys(carried.journal)).toEqual(['a', 'b', 'q']);
    expect(keys(carried.journal).filter(key => key === 'q')).toHaveLength(1);
    expect(journal.epoch).toBeTruthy();
    expect(sync([done('a'), done('b')])).toEqual({ outcome: 'unchanged' });
  });
});

describe('live-only items stay out of the positional comparison', () => {
  const board = (completed: boolean, key = 'todo'): JournalItemInput => ({
    row: row(key, 'board', { item: { type: 'todo', items: [{ text: 'alpha', completed }] }, liveOnly: true }), digest: `digest:${key}:${completed}`,
  });

  it('updates a changed board in place as one appended row, and never replaces', () => {
    const { journal, sync } = seeded([done('a'), board(false), done('b')]);
    const epoch = journal.epoch;
    const result = sync([done('a'), done('b'), board(true)]);
    expect(result).toMatchObject({ outcome: 'appended', rows: [{ itemKey: 'todo', item: { type: 'todo', items: [{ text: 'alpha', completed: true }] } }] });
    expect(keys(journal)).toEqual(['a', 'todo', 'b']);
    expect(journal.state().items[1]).toMatchObject({ itemKey: 'todo', liveOnly: true, state: 'complete' });
    expect(journal.epoch).toBe(epoch);
    expect(sync([done('a'), done('b'), board(true)])).toEqual({ outcome: 'unchanged' });
  });

  it('keeps one board through five Controller starts, with the epoch of the journal never replaced', () => {
    const { journal, sync } = seeded([done('a'), board(false)]);
    const epoch = journal.epoch;
    const outcomes = [false, false, true, true, true].map(completed => sync([done('a'), board(completed)]).outcome);
    expect(outcomes).toEqual(['unchanged', 'unchanged', 'appended', 'unchanged', 'unchanged']);
    expect(keys(journal).filter(key => key.startsWith('todo'))).toEqual(['todo']);
    expect(journal.epoch).toBe(epoch);
  });

  it('replaces for a key that is live-only in one place and native in the other', () => {
    const { journal, sync } = seeded([done('a'), live('l')]);
    expect(sync([done('a'), done('l')])).toMatchObject({ outcome: 'replaced', reason: 'changed' });
    expect(journal.state().items[1]).toMatchObject({ itemKey: 'l', liveOnly: false });
  });

  it('carries a live-only item the window lacks through an append and a replacement', () => {
    const { journal, sync } = seeded([done('a'), board(false)]);
    expect(sync([done('a'), done('b')])).toMatchObject({ outcome: 'appended' });
    expect(keys(journal)).toEqual(['a', 'todo', 'b']);
    expect(sync([done('a', 'edited'), done('b')])).toMatchObject({ outcome: 'replaced' });
    expect(keys(journal)).toEqual(['a', 'todo', 'b']);
  });
});

describe('open items', () => {
  it('ignores the background and the alias when it compares open content', () => {
    const { journal, publish, sync } = seeded([{ row: row('u', 'ask', { item: { type: 'user_message', text: 'ask' } }) }]);
    journal.alias(publish(), 'u', 'client-1');
    expect(sync([{ row: row('u', 'ask', { item: { type: 'user_message', text: 'ask' } }) }])).toEqual({ outcome: 'unchanged' });
  });

  it('carries an open item the reread lacks through a replacement, as live-only, and the next window without it changes nothing', () => {
    const { journal, sync } = seeded([done('a'), done('b'), open('o', 'partial')]);
    expect(sync([done('a', 'changed'), done('b')])).toMatchObject({ outcome: 'replaced' });
    const text = (key: string) => (journal.state().items.find(item => item.itemKey === key)?.body?.item as { text?: string } | undefined)?.text;
    expect(journal.state().items.map(item => [item.itemKey, item.state, item.liveOnly])).toEqual([['a', 'complete', false], ['b', 'complete', false], ['o', 'open', true]]);
    expect(text('o')).toBe('partial');
    expect(journal.liveOnlyCount).toBe(1);
    expect(sync([done('a', 'changed'), done('b')])).toEqual({ outcome: 'unchanged' });
  });

  it('replaces a carried open item by the reread that holds its key', () => {
    const { journal, sync } = seeded([done('a'), open('o', 'partial')]);
    sync([done('a', 'changed')]);
    expect(sync([done('a', 'changed'), done('o', 'partial and the rest')])).toMatchObject({ outcome: 'replaced' });
    expect(journal.state().items.map(item => [item.itemKey, item.state, item.liveOnly])).toEqual([['a', 'complete', false], ['o', 'complete', false]]);
  });
});

describe('the room', () => {
  it('counts the meta and the live-only items, and nothing else, as what a replacement keeps', () => {
    const { journal } = seeded([live('l'), done('a', 'a'.repeat(300))]);
    const meta = new SessionJournal({ meta: journal.state().meta, items: [] }, sequentialEpochs()).residentBytes();
    expect(journal.keptBytes()).toBe(meta + journal.liveOnlyBytes());
    expect(journal.liveOnlyBytes()).toBeGreaterThan(0);
  });

  it('counts an open item as kept, since a replacement carries it when the reread lacks it', () => {
    const { journal } = seeded([done('a', 'a'.repeat(300)), open('o', 'o'.repeat(300))]);
    const meta = new SessionJournal({ meta: journal.state().meta, items: [] }, sequentialEpochs()).residentBytes();
    expect(journal.keptBytes()).toBeGreaterThan(meta + 300);
    expect(journal.keptBytes()).toBeLessThan(journal.residentBytes() - 300);
  });
});

describe('no write for a restatement', () => {
  it('writes no item, no removal and no replacement for the same window, outcome and binding again', async () => {
    const background = { id: 'bg-1', kind: 'review' as const, status: 'visible' as const };
    const binding = { locator: 'file:a', resourceId: 'r1', status: 'available' as const };
    const window = [
      done('a', 'a', { resources: [binding], item: { type: 'tool_call', callId: 'a', name: 'shell', status: 'completed', error: null, detail: { type: 'shell', command: 'ls' }, background } }),
      open('o', 'streaming'),
    ];
    const store = new MemoryJournalStore();
    const { journal, publish, sync } = seeded();
    sync(window);
    await store.apply(journal.takeChanges()!);
    sync(window);
    expect(journal.outcome(publish(), background)).toBe(false);
    expect(journal.rebind(publish(), 'a', binding, binding)).toBeUndefined();
    const changes = journal.takeChanges();
    expect(changes).toMatchObject({ upsert: [], removed: [], replaced: false });
    expect(changes?.meta.publisher?.watermark).toBe(4);
  });

  it('is unchanged when a journal restored from its state is synced again', () => {
    const { journal, sync } = seeded([done('a'), live('l'), open('o', 'streaming')]);
    sync([done('a'), open('o', 'streaming')]);
    const restored = new SessionJournal(journal.state(), sequentialEpochs());
    const { generation, watermark } = restored.claim(PUBLISHER);
    expect(restored.sync({ publisherId: PUBLISHER, generation, sequence: watermark + 1 }, [done('a'), open('o', 'streaming')], { roomBytes: ROOM })).toEqual({ outcome: 'unchanged' });
  });
});

describe('oldestItemKey', () => {
  it('names the first item that is not live-only', () => {
    const { journal, publish } = seeded([live('l'), done('b'), done('c')]);
    expect(journal.oldestItemKey).toBe('b');
    journal.prepend(publish(), [done('a')]);
    expect(journal.oldestItemKey).toBe('a');
    expect(seeded([live('l')]).journal.oldestItemKey).toBeUndefined();
    expect(seeded().journal.oldestItemKey).toBeUndefined();
  });
});
