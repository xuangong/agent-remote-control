import { describe, expect, it } from 'vitest';
import { planWarm, retryAfterMs, WARM_FAILURE_CAP, WARM_FREE_MEMORY_MIN, type WarmFacts } from './warm-policy.js';

const facts = (over: Partial<WarmFacts> = {}): WarmFacts => ({
  ranked: ['a', 'b', 'c', 'd'], limit: 3, resident: new Set(), starting: new Set(), busy: new Set(), unavailable: new Set(), shed: new Set(),
  pressure: { freeShare: 0.5, overloaded: false }, concurrency: 2, coolingDown: false, ...over,
});

describe('planWarm admission', () => {
  it('admits the first K ranked sessions and starts them in rank order within the concurrency cap', () => {
    const plan = planWarm(facts());
    expect(plan.admitted).toEqual(['a', 'b', 'c']);
    expect(plan.start).toEqual(['a', 'b']);
    expect(plan.evict).toEqual([]);
  });
  it('counts sessions that are already starting against the concurrency cap', () => {
    expect(planWarm(facts({ starting: new Set(['a']) })).start).toEqual(['b']);
    expect(planWarm(facts({ starting: new Set(['a', 'b']) })).start).toEqual([]);
  });
  it('does not start a resident member and lets the next ranked one take the slot', () => {
    expect(planWarm(facts({ resident: new Set(['a']) })).start).toEqual(['b', 'c']);
  });
  it('skips a member whose retry is not due and gives its place to the next ranked one', () => {
    const plan = planWarm(facts({ unavailable: new Set(['a']) }));
    expect(plan.admitted).toEqual(['b', 'c', 'd']);
    expect(plan.start).toEqual(['b', 'c']);
  });
  it('admits nothing and evicts nothing when warming is off', () => {
    const plan = planWarm(facts({ limit: 0, resident: new Set(['a']) }));
    expect(plan).toEqual({ admitted: [], start: [], evict: [] });
  });
  it('does not admit a shed member while pressure lasts', () => {
    expect(planWarm(facts({ shed: new Set(['b']) })).admitted).toEqual(['a', 'c', 'd']);
  });
});

describe('planWarm pressure', () => {
  it('starts nothing under 15% free memory and evicts the lowest-priority idle resident member', () => {
    const plan = planWarm(facts({ resident: new Set(['a', 'b', 'c']), pressure: { freeShare: WARM_FREE_MEMORY_MIN - 0.01, overloaded: false } }));
    expect(plan.start).toEqual([]);
    expect(plan.evict).toEqual(['c']);
    expect(plan.admitted).toEqual(['a', 'b']);
  });
  it('treats exactly 15% free as enough room', () => {
    const plan = planWarm(facts({ pressure: { freeShare: WARM_FREE_MEMORY_MIN, overloaded: false } }));
    expect(plan.start).toEqual(['a', 'b']);
  });
  it('treats an overloaded Host as pressure whatever its free memory', () => {
    const plan = planWarm(facts({ resident: new Set(['a']), pressure: { freeShare: 0.9, overloaded: true } }));
    expect(plan.start).toEqual([]);
    expect(plan.evict).toEqual(['a']);
  });
  it('never evicts a member with a running turn or a pending interaction, and falls back to the next lowest', () => {
    const plan = planWarm(facts({ resident: new Set(['a', 'b', 'c']), busy: new Set(['c']), pressure: { freeShare: 0.05, overloaded: false } }));
    expect(plan.evict).toEqual(['b']);
  });
  it('evicts nothing when every resident member is busy', () => {
    const plan = planWarm(facts({ resident: new Set(['a', 'b']), busy: new Set(['a', 'b']), pressure: { freeShare: 0.05, overloaded: false } }));
    expect(plan.evict).toEqual([]);
    expect(plan.admitted).toEqual(['a', 'b', 'c']);
  });
  it('evicts one member per plan so a recovering Host is not emptied at once', () => {
    expect(planWarm(facts({ resident: new Set(['a', 'b', 'c']), pressure: { freeShare: 0.01, overloaded: true } })).evict).toHaveLength(1);
  });
  it('starts nothing while cooling down after an eviction', () => {
    expect(planWarm(facts({ coolingDown: true })).start).toEqual([]);
  });
  it('treats an unknown free memory as room', () => {
    expect(planWarm(facts({ pressure: { overloaded: false } })).start).toEqual(['a', 'b']);
  });
});

describe('planWarm limit lowered below the resident count', () => {
  it('evicts resident members past the limit, lowest priority first, never a busy one', () => {
    const plan = planWarm(facts({ limit: 1, resident: new Set(['a', 'b', 'c']), busy: new Set(['b']) }));
    expect(plan.admitted).toEqual(['a']);
    expect(plan.evict).toEqual(['c']);
    expect(plan.start).toEqual([]);
  });
});

describe('retryAfterMs', () => {
  it('doubles from 5 s to a 10 minute ceiling', () => {
    expect([1, 2, 3, 4, 5, 6, 9].map(retryAfterMs)).toEqual([5_000, 10_000, 20_000, 40_000, 80_000, 160_000, 600_000]);
  });
  it('names the failure cap', () => { expect(WARM_FAILURE_CAP).toBe(5); });
});
