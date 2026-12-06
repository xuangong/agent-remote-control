import { afterEach, describe, expect, it, vi } from 'vitest';
import { createIdleSessions } from './idle-sessions.js';
afterEach(() => vi.useRealTimers());

it('requires a full grace after the last lease, including reconnect churn', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'performance'] });
  const release = vi.fn(async () => {});
  const idle = createIdleSessions({ graceMs: 1000 });
  idle.watch('a', () => true, release);
  const first = idle.retain('a'), second = idle.retain('a');
  first(); first();
  await vi.advanceTimersByTimeAsync(2000);
  expect(release).not.toHaveBeenCalled();
  second();
  await vi.advanceTimersByTimeAsync(900);
  const returning = idle.retain('a'); returning();
  await vi.advanceTimersByTimeAsync(900);
  expect(release).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(200);
  expect(release).toHaveBeenCalledTimes(1);
  idle.close();
});

it('suspends while disconnected and gives a new grace after registration or unsafe activity', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'performance'] });
  let safe = true;
  const release = vi.fn(async () => {});
  const idle = createIdleSessions({ graceMs: 1000 });
  idle.watch('a', () => safe, release);
  await vi.advanceTimersByTimeAsync(900);
  idle.setConnected(false);
  await vi.advanceTimersByTimeAsync(5000);
  idle.setConnected(true);
  await vi.advanceTimersByTimeAsync(900);
  expect(release).not.toHaveBeenCalled();
  safe = false;
  await vi.advanceTimersByTimeAsync(5000);
  safe = true;
  await vi.advanceTimersByTimeAsync(900);
  expect(release).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(200);
  expect(release).toHaveBeenCalledTimes(1);
  idle.close();
});

it('lets returning demand wait for an already-started release without releasing twice', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'performance'] });
  let finish!: () => void;
  const idle = createIdleSessions({ graceMs: 1000 });
  const release = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
  idle.watch('a', () => true, release);
  await vi.advanceTimersByTimeAsync(1100);
  const unpin = idle.retain('a');
  let completed = false;
  const waiting = idle.wait('a').then(() => { completed = true; });
  await vi.advanceTimersByTimeAsync(2000);
  expect(completed).toBe(false);
  expect(release).toHaveBeenCalledTimes(1);
  finish(); await waiting;
  unpin(); idle.close();
});


it('gives a release that never settles a deadline: a waiting attach gets a reported failure and the next release is tried after a new grace', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance'] });
  const idle = createIdleSessions({ graceMs: 1000, releaseDeadlineMs: 5000 });
  let attempts = 0;
  const release = vi.fn(() => ++attempts === 1 ? new Promise<void>(() => {}) : Promise.resolve());
  idle.watch('a', () => true, release);
  await vi.advanceTimersByTimeAsync(1100);
  expect(release).toHaveBeenCalledTimes(1);
  const unpin = idle.retain('a');
  const waiting = idle.wait('a').then(() => 'passed' as const, (error: { code?: string }) => error.code);
  await vi.advanceTimersByTimeAsync(5000);
  expect(await waiting).toBe('session_release_timeout');
  // Nothing waits on the stuck release any more.
  await idle.wait('a');
  unpin();
  await vi.advanceTimersByTimeAsync(1100);
  expect(release).toHaveBeenCalledTimes(2);
  idle.close();
});

it('serializes low-frequency checks and starts a full grace only after a check finishes', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'performance'] });
  const idle = createIdleSessions({ graceMs: 1000, reconcileMs: 2000 });
  let safe = false, released = false, checks = 0;
  let finish!: (value: boolean) => void;
  idle.watch('a', () => safe, async () => { released = true; }, () => {
    checks++; return new Promise(resolve => { finish = resolve; });
  });
  await vi.advanceTimersByTimeAsync(2500);
  safe = true;
  await vi.advanceTimersByTimeAsync(5000);
  expect(released).toBe(false);
  expect(checks).toBe(1);
  finish(true);
  await vi.advanceTimersByTimeAsync(900);
  expect(released).toBe(false);
  await vi.advanceTimersByTimeAsync(200);
  expect(released).toBe(true);
  await idle.close();
});


it('backs off failed checks and pauses them while disconnected or observed', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'performance'] });
  const idle = createIdleSessions({ graceMs: 1000, reconcileMs: 2000 });
  const times: number[] = [];
  idle.watch('a', () => false, async () => { throw new Error('Unsafe release'); }, async () => {
    times.push(performance.now()); throw new Error('Unavailable');
  });
  const lease = idle.retain('a');
  await vi.advanceTimersByTimeAsync(10_000);
  expect(times).toEqual([]);
  lease();
  await vi.advanceTimersByTimeAsync(15_000);
  expect(times).toEqual([12_000, 16_000, 24_000]);
  idle.setConnected(false);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(times).toHaveLength(3);
  idle.setConnected(true);
  await vi.advanceTimersByTimeAsync(1900);
  expect(times).toHaveLength(3);
  await vi.advanceTimersByTimeAsync(200);
  expect(times.at(-1)).toBe(87_000);
  await idle.close();
});

it('releases an unheld session after 10 minutes by default', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'performance'] });
  const release = vi.fn(async () => {});
  const idle = createIdleSessions();
  idle.watch('a', () => true, release);
  await vi.advanceTimersByTimeAsync(599_999);
  expect(release).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(release).toHaveBeenCalledTimes(1);
  await idle.close();
});

it.each([
  ['graceMs', 0], ['graceMs', -1], ['graceMs', 1.5], ['graceMs', Number.NaN], ['graceMs', Number.POSITIVE_INFINITY], ['graceMs', 2 ** 53],
  ['reconcileMs', 0], ['reconcileMs', -1], ['reconcileMs', 1.5], ['reconcileMs', Number.NaN], ['reconcileMs', Number.POSITIVE_INFINITY], ['reconcileMs', 2 ** 53],
])('refuses %s of %s with a RangeError', (name, value) => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'performance'] });
  expect(() => createIdleSessions({ [name]: value })).toThrow(RangeError);
});

it('accepts the smallest positive grace and reconcile interval', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'performance'] });
  await createIdleSessions({ graceMs: 1, reconcileMs: 1 }).close();
});

/** Times at which a check that always fails runs, with the session unsafe and unheld. */
async function failingCheckTimes(options: { graceMs: number; reconcileMs: number }, untilMs: number): Promise<number[]> {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'performance'] });
  const idle = createIdleSessions(options);
  const times: number[] = [];
  idle.watch('a', () => false, async () => {}, async () => { times.push(performance.now()); throw new Error('Unavailable'); });
  await vi.advanceTimersByTimeAsync(untilMs);
  await idle.close();
  return times;
}
const gaps = (times: number[]) => times.slice(1).map((time, index) => time - times[index]!);

it('doubles the wait after each failed check and stops doubling after 10 failures', async () => {
  const times = await failingCheckTimes({ graceMs: 1000, reconcileMs: 100 }, 450_000);
  expect(times[0]).toBe(100);
  expect(gaps(times).slice(0, 9)).toEqual([200, 400, 800, 1600, 3200, 6400, 12_800, 25_600, 51_200]);
  // The 11th and later waits stay at the 10-failure wait.
  expect(gaps(times).slice(9, 12)).toEqual([102_400, 102_400, 102_400]);
});

it('never waits more than 15 minutes between failed checks', async () => {
  const times = await failingCheckTimes({ graceMs: 10_000, reconcileMs: 1000 }, 3_000_000);
  expect(gaps(times).at(-1)).toBe(900_000);
  expect(Math.max(...gaps(times))).toBe(900_000);
  expect(gaps(times).slice(8, 11)).toEqual([512_000, 900_000, 900_000]);
});

describe('a session a page shows', () => {
  it('is kept past any grace, and waits its whole grace once no page shows it (residency R1, R3)', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'performance'] });
    const release = vi.fn(async () => {});
    const idle = createIdleSessions({ graceMs: 1000 });
    idle.watch('a', () => true, release);
    idle.show('a', true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(release).not.toHaveBeenCalled();
    expect(idle.hasDemand('a')).toBe(true);
    idle.expire('a');
    await vi.advanceTimersByTimeAsync(100);
    expect(release).not.toHaveBeenCalled();
    idle.show('a', false);
    expect(idle.hasDemand('a')).toBe(false);
    await vi.advanceTimersByTimeAsync(999);
    expect(release).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(release).toHaveBeenCalledTimes(1);
    idle.close();
  });

  it('stays shown when its watch is replaced by a restoration', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'performance'] });
    const release = vi.fn(async () => {});
    const idle = createIdleSessions({ graceMs: 1000 });
    idle.watch('a', () => true, release);
    idle.show('a', true);
    idle.watch('a', () => true, release);
    await vi.advanceTimersByTimeAsync(5000);
    expect(release).not.toHaveBeenCalled();
    idle.close();
  });
});

describe('the release grace of one session', () => {
  it('replaces the default grace: released at 300 ms, not at 299 ms (residency R3, R4)', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'performance'] });
    const release = vi.fn(async () => {});
    const idle = createIdleSessions({ graceMs: 1000 });
    idle.watch('a', () => true, release, undefined, 300);
    await vi.advanceTimersByTimeAsync(299);
    expect(release).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(release).toHaveBeenCalledTimes(1);
    idle.close();
  });

  it.each([0, -1, 1.5, Number.NaN])('refuses %s with a RangeError', grace => {
    const idle = createIdleSessions();
    expect(() => idle.watch('a', () => true, async () => {}, undefined, grace)).toThrow(RangeError);
    idle.close();
  });
});

it('releases a held and shown session on request, joins a release under way, and leaves an unwatched or released one alone', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'performance'] });
  const release = vi.fn(async () => {});
  const idle = createIdleSessions({ graceMs: 60_000 });
  idle.watch('a', () => false, release);
  idle.retain('a'); idle.show('a', true);
  await Promise.all([idle.releaseNow('a'), idle.releaseNow('a')]);
  expect(release).toHaveBeenCalledTimes(1);
  await idle.releaseNow('a'); await idle.releaseNow('unknown');
  expect(release).toHaveBeenCalledTimes(1);
  idle.close();
});

it('reports a release that fails and lets a later request try again', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'performance'] });
  let fail = true;
  const release = vi.fn(async () => { if (fail) throw new Error('busy'); });
  const idle = createIdleSessions({ graceMs: 60_000 });
  idle.watch('a', () => false, release);
  await expect(idle.releaseNow('a')).rejects.toThrow('busy');
  fail = false;
  await idle.releaseNow('a');
  expect(release).toHaveBeenCalledTimes(2);
  idle.close();
});
