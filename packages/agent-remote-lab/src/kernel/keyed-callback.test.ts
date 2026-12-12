import { expect, it } from 'vitest';
import { renderHook } from '../test/render-hook.js';
import { useKeyedCallback, useLatestCallback } from './keyed-callback.js';

it('keeps a keyed callback while its keys are the same, and each call computes from the newest closure', async () => {
  let key = 'a', value = 1;
  const hook = await renderHook(() => useKeyedCallback(() => `${key}:${value}`, [key]));
  const first = hook.result.current;
  value = 2;
  await hook.rerender();
  expect(hook.result.current).toBe(first);
  expect(first()).toBe('a:2');
  key = 'b';
  await hook.rerender();
  expect(hook.result.current).not.toBe(first);
  expect(hook.result.current()).toBe('b:2');
});

it('keeps a latest callback for the life of its component and runs the newest handler', async () => {
  let count = 0;
  const hook = await renderHook(() => { const step = count; return useLatestCallback((add: number) => step + add); });
  const first = hook.result.current;
  count = 5;
  await hook.rerender();
  expect(hook.result.current).toBe(first);
  expect(first(1)).toBe(6);
});
