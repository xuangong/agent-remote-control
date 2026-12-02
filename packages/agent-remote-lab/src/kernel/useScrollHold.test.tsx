// @vitest-environment jsdom
import { act, useRef, useState } from 'react';
import { expect, it } from 'vitest';
import { render } from '../test/setup.js';
import { useScrollHold } from './useScrollHold.js';

let hold!: ReturnType<typeof useScrollHold>, bump!: () => void;
function List() {
  const scroller = useRef<HTMLDivElement>(null);
  const [, setRevision] = useState(0);
  hold = useScrollHold(scroller); bump = () => setRevision(value => value + 1);
  return <div ref={scroller} data-testid="list" />;
}
const frames = () => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));

it('puts a list back where it was after a change that moved it, and lets go once the change has settled', async () => {
  const container = await render(<List />);
  const list = container.querySelector<HTMLElement>('[data-testid="list"]')!;
  list.scrollTop = 300;
  // The engine clamps the position while the change commits; the hold puts it back before anything paints.
  await act(async () => { await hold(async () => { list.scrollTop = 236; bump(); }); });
  expect(list.scrollTop).toBe(300);
  await act(async () => { await frames(); });
  list.scrollTop = 120; await act(async () => bump());
  expect(list.scrollTop).toBe(120);
});

it('lets go when the reader scrolls', async () => {
  const container = await render(<List />);
  const list = container.querySelector<HTMLElement>('[data-testid="list"]')!;
  list.scrollTop = 300;
  let finish!: () => void;
  const pending = hold(() => new Promise<void>(resolve => { finish = resolve; }));
  list.dispatchEvent(new Event('wheel'));
  list.scrollTop = 150; await act(async () => bump());
  expect(list.scrollTop).toBe(150);
  finish(); await act(async () => { await pending; });
});
