import { describe, expect, it } from 'vitest';
import { resolveDrop, type DragSubject, type Slot } from './roster-drag.js';

/** Three groups people made, then the default group, stacked 100 px each from y = 0. */
const slots: Slot[] = [{ key: 'a', groupId: 'a', top: 0, bottom: 100 }, { key: 'b', groupId: 'b', top: 100, bottom: 200 }, { key: 'c', groupId: 'c', top: 200, bottom: 300 }, { key: 'default', top: 300, bottom: 400 }];
const bot = (groupId: string): DragSubject => ({ kind: 'bot', key: 'k', name: 'Ink', groupId });
const group = (groupId: string): DragSubject => ({ kind: 'group', groupId, title: groupId });

describe('where a drag lands', () => {
  // Each row: the assistant's group, the pointer's y, and the drop.
  const onto: Array<[string, number, unknown]> = [
    ['a', 150, { kind: 'into', groupId: 'b' }], ['a', 50, undefined], ['a', 350, { kind: 'into', groupId: undefined }], ['b', 350, { kind: 'into', groupId: undefined }],
    ['a', 1000, { kind: 'into', groupId: undefined }], ['c', -40, { kind: 'into', groupId: 'a' }],
  ];
  for (const [from, y, drop] of onto) it(`moves an assistant of ${from} dropped at ${y}`, () => expect(resolveDrop(bot(from), y, slots)).toEqual(drop));
  it('keeps an assistant of the default group where it is when dropped on that group', () => expect(resolveDrop(bot(''), 350, slots)).toBeUndefined());
  it('lands nowhere without sections', () => expect(resolveDrop(bot('a'), 10, [])).toBeUndefined());

  // Each row: the group dragged, the pointer's y, and the index among the other groups people made.
  const places: Array<[string, number, number, string | undefined]> = [
    ['a', 120, 0, 'b'], ['a', 240, 1, 'c'], ['a', 290, 2, undefined], ['c', 20, 0, 'a'], ['c', 80, 1, 'b'], ['b', 380, 2, undefined],
  ];
  for (const [id, y, index, before] of places) it(`places group ${id} dropped at ${y} at ${index}`, () => expect(resolveDrop(group(id), y, slots)).toEqual({ kind: 'place', index, ...(before ? { before } : {}) }));
  it('drops a group where it is as no drop', () => expect(resolveDrop(group('b'), 150, slots, { index: 1 })).toBeUndefined());
  it('never lets a group below the default group', () => expect(resolveDrop(group('a'), 399, slots)).toMatchObject({ kind: 'place', index: 2 }));
});
