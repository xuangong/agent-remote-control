import { describe, expect, it } from 'vitest';
import { GIB, type MemoryFacts, type ResidentRuntime } from './resident-budget.js';
import { createResidentKeeper } from './resident-keeper.js';

/** `memory` null: the platform gives no figures. */
function harness(runtimes: ResidentRuntime[], memory: MemoryFacts | null = { total: 16 * GIB, available: 8 * GIB }, configured?: number) {
  const released: Array<[string, string, boolean]> = [];
  let usable = true;
  const keeper = createResidentKeeper({
    usable: () => usable, memory: async () => memory ?? undefined, runtimes: () => runtimes, configuredCap: () => configured,
    release: async (key, reason, warm) => { released.push([key, reason, warm]); runtimes = runtimes.filter(item => item.key !== key); },
    schedule: () => () => {},
  });
  return { keeper, released, setUsable(value: boolean) { usable = value; }, setMemory(value: MemoryFacts) { memory = value; } };
}
const idle = (key: string, lastUsedAt: number, extra: Partial<ResidentRuntime> = {}): ResidentRuntime => ({ key, busy: false, lastUsedAt, ...extra });

describe('the resident keeper (K1 to K3)', () => {
  it('releases idle runtimes past the cap the memory gives, least recently used first, and keeps a working one', async () => {
    const runtimes = [idle('working', 0, { busy: true }), ...Array.from({ length: 7 }, (_, index) => idle(`s${index}`, index))];
    const h = harness(runtimes);
    await h.keeper.pass();
    expect(h.released).toEqual([['s0', 'budget', false], ['s1', 'budget', false], ['s2', 'budget', false]]);
    expect(h.keeper.view()).toEqual({ cap: 5, resident: 8, pressure: [], hold: false });
  });
  it('takes the cap the owner configured for the Host', async () => {
    const h = harness([idle('a', 0), idle('b', 1), idle('c', 2)], null, 1);
    await h.keeper.pass();
    expect(h.released.map(([key]) => key)).toEqual(['a', 'b']);
    expect(h.keeper.cap()).toBe(1);
  });
  it('under swap pressure releases one runtime a pass, says why, and holds new starts', async () => {
    const h = harness([idle('a', 0), idle('w', 0, { warmRank: 0 })], { total: 16 * GIB, available: 8 * GIB, swap: { total: 2 * GIB, used: 1.5 * GIB } });
    await h.keeper.pass();
    expect(h.released).toEqual([['a', 'pressure', false]]);
    expect(h.keeper.hold()).toBe(true);
    await h.keeper.pass();
    expect(h.released).toEqual([['a', 'pressure', false], ['w', 'pressure', true]]);
    h.setMemory({ total: 16 * GIB, available: 8 * GIB });
    await h.keeper.pass();
    expect(h.keeper.view()).toMatchObject({ pressure: [], hold: false });
  });
  it('has no budget without memory figures or a cap the owner set (K4)', async () => {
    const h = harness([idle('a', 0), idle('b', 0)], null);
    await h.keeper.pass();
    expect(h.released).toEqual([]);
    expect(h.keeper.view()).toEqual({ resident: 2, pressure: [], hold: false });
    expect(h.keeper.cap()).toBeUndefined();
  });
  it('does nothing while the Controller is not usable', async () => {
    const h = harness([idle('a', 0), idle('b', 0)], undefined, 1);
    h.setUsable(false);
    await h.keeper.pass();
    expect(h.released).toEqual([]);
  });
});
