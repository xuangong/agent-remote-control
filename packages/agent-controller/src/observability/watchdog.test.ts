import { describe, expect, it } from 'vitest';
import { createRequestScope } from './request-scope.js';
import { createWatchdog, type WatchdogTimer } from './watchdog.js';

function harness(deadline = 20_000) {
  let t = 0; const hangs: string[] = []; let tick: (() => void) | undefined; let timers = 0, stops = 0;
  const timer: WatchdogTimer = { every(callback) { timers++; tick = callback; return () => { stops++; tick = undefined; }; } };
  const dog = createWatchdog({ now: () => t, deadlineOf: () => deadline, onHang: scope => { hangs.push(scope.requestId); }, timer });
  const scope = (id: string) => createRequestScope({ requestId: id, operation: 'session_attach' }, () => t);
  return { dog, scope, hangs, advance: (ms: number) => { t += ms; tick?.(); }, timers: () => timers, stops: () => stops };
}

describe('watchdog', () => {
  it('reports a request open past its deadline once, and not before (D1)', () => {
    const h = harness(); h.dog.watch(h.scope('req-1'));
    h.advance(19_999); expect(h.hangs).toEqual([]);
    h.advance(1); expect(h.hangs).toEqual(['req-1']);
    h.advance(60_000); expect(h.hangs).toEqual(['req-1']);
  });
  it('never reports a request that finished in time (D2)', () => {
    const h = harness(); const stop = h.dog.watch(h.scope('req-1'));
    h.advance(5000); stop(); h.advance(60_000);
    expect(h.hangs).toEqual([]);
  });
  it('holds a timer only while a request is open (D3)', () => {
    const h = harness(); expect(h.timers()).toBe(0);
    const a = h.dog.watch(h.scope('a')), b = h.dog.watch(h.scope('b'));
    expect(h.timers()).toBe(1);
    a(); expect(h.stops()).toBe(0); b(); expect(h.stops()).toBe(1);
    h.dog.watch(h.scope('c')); expect(h.timers()).toBe(2);
  });
  it('keeps scanning when a report throws (D4)', () => {
    let t = 0; let tick!: () => void; const seen: string[] = [];
    const dog = createWatchdog({ now: () => t, deadlineOf: () => 10, timer: { every(callback) { tick = callback; return () => undefined; } },
      onHang: scope => { seen.push(scope.requestId); throw new Error('sink'); } });
    dog.watch(createRequestScope({ requestId: 'a', operation: 'send' }, () => t)); dog.watch(createRequestScope({ requestId: 'b', operation: 'send' }, () => t));
    t = 11; tick();
    expect(seen).toEqual(['a', 'b']);
  });
});
