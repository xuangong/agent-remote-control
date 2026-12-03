import { describe, expect, it } from 'vitest';
import { createWaitRegistry } from './pending-waits.js';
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
});
