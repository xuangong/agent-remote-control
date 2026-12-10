import { expect, it } from 'vitest';
import { WindowGroupRevisionsStore } from './window-group-revisions.js';

const frame = (fields: object) => ({ protocolVersion: '1.8.0' as const, type: 'window_groups' as const, groups: [], ...fields });

it('holds the revision of each group the Relay names, replaced by a snapshot, advanced by changes and dropped on deletion', () => {
  const store = new WindowGroupRevisionsStore(), seen: Array<[boolean, Array<[string, number]>]> = [];
  const stop = store.subscribe(view => seen.push([view.loaded, [...view.revisions]]));
  store.apply(frame({ snapshot: true, groups: [{ id: 'release', revision: 2 }, { id: 'archive', revision: 1 }] }));
  store.apply(frame({ groups: [{ id: 'release', revision: 3 }] }));
  store.apply(frame({ removed: ['archive'] }));
  store.apply(frame({ snapshot: true, groups: [{ id: 'docs', revision: 1 }] }));
  stop();
  store.apply(frame({ groups: [{ id: 'docs', revision: 2 }] }));
  expect(seen).toEqual([
    [false, []],
    [true, [['release', 2], ['archive', 1]]],
    [true, [['release', 3], ['archive', 1]]],
    [true, [['release', 3]]],
    [true, [['docs', 1]]],
  ]);
});
