import { describe, expect, it, vi } from 'vitest';
import { ABANDON_GRACE_MS, WaitAbandonedError, createWaitRegistry } from './pending-waits.js';
import { createRequestScope, runInRequest } from './request-scope.js';

const clock = () => { let t = 0; return { now: () => t, advance: (ms: number) => { t += ms; } }; };
const gate = () => { let open!: (value?: unknown) => void, fail!: (error: Error) => void; const promise = new Promise((resolve, reject) => { open = resolve; fail = reject; }); return { promise, open, fail }; };

describe('pending waits', () => {
  it('lists a wait from the call until it settles, and settles as the wait does (P1)', async () => {
    const c = clock(); const registry = createWaitRegistry(c.now); const wait = gate();
    const observed = registry.observe('release', wait.promise, { ref: 'ab12' });
    c.advance(700);
    expect(registry.snapshot()).toEqual([{ label: 'release', sessionRef: 'ab12', startedAtMs: 0, ageMs: 700 }]);
    wait.open('done'); await expect(observed).resolves.toBe('done');
    expect(registry.size()).toBe(0);
    const failing = gate(); const failed = registry.observe('dispose', failing.promise, {});
    failing.fail(new Error('no')); await expect(failed).rejects.toThrow('no');
    expect(registry.size()).toBe(0);
  });
  it('lists the waits of a request, and of its session when no request started them (P2)', () => {
    const c = clock(); const registry = createWaitRegistry(c.now);
    const scope = createRequestScope({ requestId: 'req-1', operation: 'session_attach' }, c.now);
    runInRequest(scope, () => { void registry.observe('resume', gate().promise, { ref: 'aa' }); });
    void registry.observe('release', gate().promise, { ref: 'bb' });
    void registry.observe('idle_wait', gate().promise, { ref: 'cc' });
    expect(registry.snapshot({ requestId: 'req-1' }).map(wait => wait.label)).toEqual(['resume']);
    expect(registry.snapshot({ requestId: 'req-1', sessionRef: 'bb' }).map(wait => wait.label)).toEqual(['resume', 'release']);
  });
  it('marks a wait past its deadline overdue and cancels nothing (P3)', async () => {
    const c = clock(); const registry = createWaitRegistry(c.now); const wait = gate();
    const observed = registry.observe('resume', wait.promise, { deadlineMs: 15_000 });
    c.advance(15_000); expect(registry.snapshot()[0]).not.toHaveProperty('overdue');
    c.advance(1); expect(registry.snapshot()[0]).toMatchObject({ overdue: true, deadlineMs: 15_000 });
    wait.open(); await observed;
  });
  it('lists at most 512 waits and still awaits the rest (P4)', async () => {
    const registry = createWaitRegistry(() => 0);
    for (let index = 0; index < 600; index++) void registry.observe('release', gate().promise, {});
    expect(registry.size()).toBe(512);
    await expect(registry.observe('release', Promise.resolve(5), {})).resolves.toBe(5);
  });
  describe('an abandonable wait past its deadline and grace (P6)', () => {
    it('settles with a typed failure and leaves the registry, whatever the work does later', async () => {
      vi.useFakeTimers();
      try {
        const registry = createWaitRegistry(() => Date.now()); const work = gate();
        const observed = registry.observe('dispose', work.promise, { ref: 'aa', deadlineMs: 5000, abandonable: true });
        const failure = expect(observed).rejects.toBeInstanceOf(WaitAbandonedError);
        await vi.advanceTimersByTimeAsync(5000 + ABANDON_GRACE_MS - 1);
        expect(registry.size()).toBe(1);
        await vi.advanceTimersByTimeAsync(1);
        await failure;
        expect(registry.size()).toBe(0);
        work.fail(new Error('late')); work.open();
        await vi.advanceTimersByTimeAsync(0);
      } finally { vi.useRealTimers(); }
    });
    it('passes a wait that settles in time, and one without the flag stays listed and awaited', async () => {
      vi.useFakeTimers();
      try {
        const registry = createWaitRegistry(() => Date.now()); const fast = gate(); const plain = gate();
        const settled = registry.observe('dispose', fast.promise, { deadlineMs: 5000, abandonable: true });
        void registry.observe('relay_register', plain.promise, { deadlineMs: 5000 });
        fast.open('ok'); await expect(settled).resolves.toBe('ok');
        await vi.advanceTimersByTimeAsync(60_000);
        expect(registry.snapshot().map(wait => wait.label)).toEqual(['relay_register']);
      } finally { vi.useRealTimers(); }
    });
  });
});
