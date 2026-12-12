import { describe, expect, it } from 'vitest';

import { openJournal, text } from './journal.test-fixture.js';
import { SessionJournal } from './session-journal.js';
import { sequentialEpochs } from './testing.js';

const encoder = new TextEncoder();
const utf8 = (value: unknown) => encoder.encode(JSON.stringify(value)).length;
const whole = (key: string, words: string) => ({ row: text(key, `${key}:0`, words), digest: `digest-${key}` });

describe('extending a journal with complete items', () => {
  it('adds the items after the last, in order, and leaves an item it holds as it is, so a replay adds nothing twice', () => {
    const { journal, publish } = openJournal();
    journal.append(publish(), text('m1', 'm1', 'live'));
    journal.complete(publish(), 'm1', 'digest-m1');
    const first = journal.extend(publish(), [whole('m2', 'two'), whole('m3', 'three')]);
    expect(first.map(row => row.itemKey)).toEqual(['m2', 'm3']);
    const replay = journal.extend(publish(), [whole('m2', 'two'), whole('m3', 'three'), whole('m4', 'four')]);
    expect(replay.map(row => row.itemKey)).toEqual(['m4']);
    const { items } = journal.state();
    expect(items.map(item => item.itemKey)).toEqual(['m1', 'm2', 'm3', 'm4']);
    expect(items.map(item => item.body?.item.type === 'assistant_message' ? item.body.item.text : '')).toEqual(['live', 'two', 'three', 'four']);
    expect(items.slice(1).every(item => item.state === 'complete')).toBe(true);
    expect(items.map(item => item.seqStart)).toEqual([1, 2, 3, 4]);
    const { meta } = journal.state();
    expect(journal.residentBytes()).toBe(utf8(meta) + items.reduce((total, item) => total + utf8(item), 0));
    expect(new SessionJournal(journal.state(), sequentialEpochs()).state().items.map(item => item.itemKey)).toEqual(['m1', 'm2', 'm3', 'm4']);
  });

  it('takes an item once when the same extend names it twice', () => {
    const { journal, publish } = openJournal();
    expect(journal.extend(publish(), [whole('a', 'one'), whole('a', 'one')]).map(row => row.itemKey)).toEqual(['a']);
  });
});
