/**
 * A clock a test moves by hand. It is the scheduler of the publisher and the journal service, so every timer fires when the clock
 * advances and nothing waits on the wall clock.
 */
export function virtualClock(start = 1_000_000) {
  let now = start;
  let nextId = 0;
  const timers = new Map<number, { at: number; callback: () => void }>();
  return {
    now: (): number => now,
    setTimeout(callback: () => void, delayMs: number): unknown {
      const id = ++nextId;
      timers.set(id, { at: now + Math.max(0, delayMs), callback });
      return id;
    },
    clearTimeout(timer: unknown): void { timers.delete(timer as number); },
    advance(ms: number): void {
      const target = now + ms;
      for (;;) {
        let due: [number, { at: number; callback: () => void }] | undefined;
        for (const entry of timers) if (entry[1].at <= target && (!due || entry[1].at < due[1].at)) due = entry;
        if (!due) break;
        timers.delete(due[0]);
        now = Math.max(now, due[1].at);
        due[1].callback();
      }
      now = target;
    },
    pending: (): number => timers.size,
  };
}

export type VirtualClock = ReturnType<typeof virtualClock>;

const tick = () => new Promise<void>(resolve => setImmediate(resolve));

/**
 * SHA-256 digests in flight (the publisher's item digests). They resolve on a worker thread after real time, which a loaded
 * machine stretches, so the virtual clock must not move and a scenario must not end while one runs.
 */
const digestsInFlight = new Set<Promise<unknown>>();
let digestsTracked = false;
function trackDigests(): void {
  if (digestsTracked) return;
  digestsTracked = true;
  const subtle = globalThis.crypto.subtle;
  type Digest = typeof subtle.digest;
  const digest = subtle.digest.bind(subtle);
  subtle.digest = ((algorithm: Parameters<Digest>[0], data: Parameters<Digest>[1]) => {
    const running = digest(algorithm, data);
    digestsInFlight.add(running);
    running.then(() => digestsInFlight.delete(running), () => digestsInFlight.delete(running));
    return running;
  }) as Digest;
}

/** Runs the event loop until no digest is in flight and the work that follows them has had its turns. */
async function quiesce(): Promise<void> {
  do {
    if (digestsInFlight.size > 0) await Promise.allSettled([...digestsInFlight]);
    for (let at = 0; at < 3; at += 1) await tick();
  } while (digestsInFlight.size > 0);
}

/**
 * Lets work that runs on the event loop (digests, the in-memory hand-offs) finish before the clock moves each step. `settle` lets
 * a stretch of virtual time pass and `until` polls a condition; neither waits on the wall clock, and neither moves the clock or
 * returns while a digest is still running, so a timer fires at the virtual time its cause happened and a transcript ends complete.
 */
export function driver(clock: VirtualClock, stepMs = 5) {
  trackDigests();
  return {
    async settle(ms = 30): Promise<void> {
      for (let spent = 0; spent < ms; spent += stepMs) { await quiesce(); clock.advance(stepMs); }
      await quiesce();
    },
    async until(check: () => boolean | Promise<boolean>, label: string, virtualMs = 20_000): Promise<void> {
      for (let spent = 0; spent <= virtualMs; spent += stepMs) {
        await quiesce();
        if (await check()) return;
        clock.advance(stepMs);
      }
      throw new Error(`Timed out waiting for ${label}.`);
    },
  };
}
