import { afterAll, expect, it } from 'vitest';
import { driver, virtualClock } from './virtual-clock.js';

// A digest the test finishes by hand, as a worker thread on a loaded machine finishes it whenever it gets the CPU.
const subtle = globalThis.crypto.subtle;
const realDigest = subtle.digest;
const held: Array<() => void> = [];
subtle.digest = ((..._args: Parameters<typeof realDigest>) => new Promise<ArrayBuffer>(resolve => { held.push(() => resolve(new ArrayBuffer(32))); })) as typeof realDigest;
const clock = virtualClock(0);
const { settle, until } = driver(clock);
afterAll(() => { subtle.digest = realDigest; });

const turns = async (count: number) => { for (let at = 0; at < count; at += 1) await new Promise<void>(resolve => { setImmediate(resolve); }); };

it('holds the virtual clock and does not return from settle while a digest runs, however many turns it takes', async () => {
  const start = clock.now();
  let digested = false;
  void subtle.digest('SHA-256', new Uint8Array([1])).then(() => { digested = true; });
  let settled = false;
  const settling = settle(20).then(() => { settled = true; });
  await turns(500);
  expect(clock.now()).toBe(start);
  expect(settled).toBe(false);
  held.shift()!();
  await settling;
  expect(digested).toBe(true);
  expect(clock.now()).toBe(start + 20);
});

it('checks a condition only once no digest is running, and moves the clock only between checks', async () => {
  const start = clock.now();
  let done = false;
  void subtle.digest('SHA-256', new Uint8Array([2])).then(() => { done = true; });
  let found = false;
  const waiting = until(() => done, 'the digest').then(() => { found = true; });
  await turns(500);
  expect(found).toBe(false);
  expect(clock.now()).toBe(start);
  held.shift()!();
  await waiting;
  expect(clock.now()).toBe(start);
});
