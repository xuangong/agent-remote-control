import { describe, expect, it } from 'vitest';
import { trackedNativeProcesses, type TrackedProcessPorts } from './tracked-processes.js';

function setup(overrides: Partial<TrackedProcessPorts> = {}): TrackedProcessPorts {
  const facts: Record<string, { pid?: number; alive: boolean; ageMs?: number }> = { a: { pid: 11, alive: true, ageMs: 5000 }, b: { alive: false }, c: { pid: 33, alive: false }, d: { pid: 44, alive: true } };
  return {
    bindings: () => ['a', 'b', 'c', 'd', 'e'].map(nativeSessionId => ({ providerId: 'claude', nativeSessionId })),
    facts: async (_provider, id) => facts[id],
    titles: async () => new Map([['a', 'Fix the build']]),
    ...overrides,
  };
}

describe('tracked native processes', () => {
  it('lists each session whose provider reports a native process, with its address, title and age', async () => {
    const list = await trackedNativeProcesses(setup(), 'host-1');
    expect(list).toEqual([
      { pid: 11, providerId: 'claude', nativeSessionId: 'a', address: 'host-1/claude/a', title: 'Fix the build', ageMs: 5000, alive: true },
      { pid: 33, providerId: 'claude', nativeSessionId: 'c', address: 'host-1/claude/c', alive: false },
      { pid: 44, providerId: 'claude', nativeSessionId: 'd', address: 'host-1/claude/d', alive: true },
    ]);
  });
  it('names the Host local while it is not registered', async () => {
    const [first] = await trackedNativeProcesses(setup(), undefined);
    expect(first!.address).toBe('local/claude/a');
  });
  it('skips a session whose facts fail, and titles it cannot read', async () => {
    const list = await trackedNativeProcesses(setup({ facts: async (_p, id) => { if (id === 'a') throw new Error('ps failed'); return id === 'd' ? { pid: 44, alive: true } : undefined; }, titles: async () => { throw new Error('x'); } }), 'h');
    expect(list.map(item => item.pid)).toEqual([44]);
    expect(list[0]).not.toHaveProperty('title');
  });
  it('lists one pid once even when two bindings point at it, and reads at most the limit of sessions', async () => {
    const twice = await trackedNativeProcesses(setup({ facts: async () => ({ pid: 7, alive: true }) }), 'h');
    expect(twice.map(item => item.pid)).toEqual([7]);
    let reads = 0;
    await trackedNativeProcesses(setup({ bindings: () => Array.from({ length: 500 }, (_, index) => ({ providerId: 'claude', nativeSessionId: `s${index}` })), facts: async () => { reads += 1; return undefined; } }), 'h', { limit: 64 });
    expect(reads).toBe(64);
  });
});
