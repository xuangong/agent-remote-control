// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { render, rerender, unmount } from '../test/setup.js';
import { TIMELINE_READER_WAIT_MS, useTimelineAction, useTimelineReader } from './useTimelineAction.js';

it('uses current actions and rejects callbacks retained after a scope change, removal, or unmount', async () => {
  let action: (() => string) | undefined;
  function Controls({ scope, callback }: { scope: string; callback?: () => string }) {
    action = useTimelineAction(scope, callback);
    return null;
  }
  const first = vi.fn(() => 'first');
  const second = vi.fn(() => 'second');
  const container = await render(<Controls scope="one" callback={first} />);
  const retained = action!;
  await rerender(container, <Controls scope="one" callback={second} />);
  expect(action).toBe(retained);
  expect(retained()).toBe('second');
  expect(first).not.toHaveBeenCalled();
  await rerender(container, <Controls scope="two" callback={first} />);
  expect(retained).toThrow('no longer available');
  expect(action!()).toBe('first');
  const removed = action!;
  await rerender(container, <Controls scope="two" />);
  expect(action).toBeUndefined();
  expect(removed).toThrow('no longer available');
  await rerender(container, <Controls scope="two" callback={second} />);
  const unmounted = action!;
  await unmount(container);
  expect(unmounted).toThrow('no longer available');
});

it('offers a file reader before the conversation can read: a read waits for the reader, and fails saying so when none comes', async () => {
  vi.useFakeTimers();
  try {
    let reader: ((locator: string) => Promise<string>) | undefined;
    function Reader({ scope, read }: { scope: string; read?: (locator: string) => Promise<string> }) {
      reader = useTimelineReader(scope, read);
      return null;
    }
    const container = await render(<Reader scope="one" />);
    const early = reader!('a.png');
    const read = vi.fn(async (locator: string) => `bytes of ${locator}`);
    await rerender(container, <Reader scope="one" read={read} />);
    await expect(early).resolves.toBe('bytes of a.png');

    await rerender(container, <Reader scope="two" />);
    const never = reader!('b.png');
    const refused = expect(never).rejects.toThrow('This view cannot read files from the computer.');
    await vi.advanceTimersByTimeAsync(TIMELINE_READER_WAIT_MS);
    await refused;
    expect(read).toHaveBeenCalledTimes(1);
    await unmount(container);
  } finally { vi.useRealTimers(); }
});
