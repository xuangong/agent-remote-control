import { describe, expect, it } from 'vitest';
import { ProcessSurvivedError, endProcess, type ProcessEndPorts } from './process-end.js';

/** A process table with a clock: a process leaves at the time its behaviour says, and signals are recorded. */
function table(behaviour: { pid: number; exitsOn?: 'SIGTERM' | 'SIGKILL' | 'never'; afterMs?: number }, platform: NodeJS.Platform = 'darwin') {
  let clock = 0, gone = false, pending: { at: number } | undefined;
  const signals: string[] = [], tree: number[] = [];
  const ports: ProcessEndPorts = {
    platform,
    now: () => clock,
    sleep: async ms => { clock += ms; if (pending && clock >= pending.at) { gone = true; pending = undefined; } },
    alive: pid => pid === behaviour.pid && !gone,
    signal(pid, signal) {
      if (pid !== behaviour.pid || gone) throw Object.assign(new Error('no such process'), { code: 'ESRCH' });
      signals.push(`${signal}:${pid}`);
      if (behaviour.exitsOn === signal) pending = { at: clock + (behaviour.afterMs ?? 0) };
    },
    async treeKill(pid) { tree.push(pid); if (behaviour.exitsOn !== 'never') { gone = true; } },
  };
  return { ports, signals, tree, clock: () => clock };
}

describe('endProcess', () => {
  it('signals nothing to a process that is already gone', async () => {
    const t = table({ pid: 10 }); t.ports.signal = () => { throw new Error('must not signal'); };
    await expect(endProcess(99, 2000, t.ports)).resolves.toBe('exited');
  });
  it('ends a process that answers SIGTERM within the grace without SIGKILL', async () => {
    const t = table({ pid: 10, exitsOn: 'SIGTERM', afterMs: 300 });
    await expect(endProcess(10, 2000, t.ports)).resolves.toBe('terminated');
    expect(t.signals).toEqual(['SIGTERM:10']);
    expect(t.clock()).toBeLessThan(2000);
  });
  it('sends SIGKILL once the grace passed and reports a kill', async () => {
    const t = table({ pid: 10, exitsOn: 'SIGKILL' });
    await expect(endProcess(10, 2000, t.ports)).resolves.toBe('killed');
    expect(t.signals).toEqual(['SIGTERM:10', 'SIGKILL:10']);
    expect(t.clock()).toBeGreaterThanOrEqual(2000);
  });
  it('fails, and says so, when the process outlives SIGKILL and its grace', async () => {
    const t = table({ pid: 10, exitsOn: 'never' });
    await expect(endProcess(10, 1000, t.ports)).rejects.toBeInstanceOf(ProcessSurvivedError);
  });
  it('signals only the pid it was given, never a group', async () => {
    const t = table({ pid: 10, exitsOn: 'SIGTERM' });
    await endProcess(10, 1000, t.ports);
    expect(t.signals.every(entry => /^SIG(TERM|KILL):10$/.test(entry))).toBe(true);
  });
  it('uses a tree kill of that pid alone on Windows, without signals', async () => {
    const t = table({ pid: 10 }, 'win32');
    await expect(endProcess(10, 2000, t.ports)).resolves.toBe('killed');
    expect(t.tree).toEqual([10]);
    expect(t.signals).toEqual([]);
  });
  it('fails on Windows when the process is still there after the tree kill and its grace', async () => {
    const t = table({ pid: 10, exitsOn: 'never' }, 'win32');
    await expect(endProcess(10, 600, t.ports)).rejects.toBeInstanceOf(ProcessSurvivedError);
  });
  it('refuses a pid that is not a plain process id', async () => {
    const t = table({ pid: 10 });
    for (const bad of [0, -1, 1.5, Number.NaN, 2 ** 40]) await expect(endProcess(bad, 100, t.ports)).rejects.toThrow(/process id/);
  });
});
