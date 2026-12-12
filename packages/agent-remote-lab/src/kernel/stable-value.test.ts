import { expect, it } from 'vitest';
import { renderHook } from '../test/render-hook.js';
import { sameData, useStableValue } from './stable-value.js';

class Store { constructor(readonly name: string) {} }

it('compares arrays, plain objects, Maps and Sets by contents and other objects by identity', () => {
  const store = new Store('drafts');
  expect(sameData([{ id: 'A', path: [1, 2] }], [{ id: 'A', path: [1, 2] }])).toBe(true);
  expect(sameData([{ id: 'A' }], [{ id: 'B' }])).toBe(false);
  expect(sameData({ a: 1 }, { a: 1, b: undefined })).toBe(false);
  expect(sameData(new Map([['A', { slot: 1 }]]), new Map([['A', { slot: 1 }]]))).toBe(true);
  expect(sameData(new Map([['A', { slot: 1 }]]), new Map([['A', { slot: 2 }]]))).toBe(false);
  expect(sameData(new Set(['A']), new Set(['A']))).toBe(true);
  expect(sameData(new Set(['A']), new Set(['B']))).toBe(false);
  expect(sameData({ store }, { store })).toBe(true);
  expect(sameData({ store }, { store: new Store('drafts') })).toBe(false);
  const handler = () => undefined;
  expect(sameData({ handler }, { handler })).toBe(true);
  expect(sameData({ handler }, { handler: () => undefined })).toBe(false);
});

it('returns the previous value while a rebuilt one is equal, and the new one once it differs', async () => {
  let path = ['A', 'B'];
  const hook = await renderHook(() => useStableValue(path.map(id => ({ id }))));
  const first = hook.result.current;
  await hook.rerender();
  expect(hook.result.current).toBe(first);
  path = ['A', 'C'];
  await hook.rerender();
  expect(hook.result.current).not.toBe(first);
  expect(hook.result.current).toEqual([{ id: 'A' }, { id: 'C' }]);
});
