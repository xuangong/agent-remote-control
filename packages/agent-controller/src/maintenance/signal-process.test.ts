import { describe, expect, it } from 'vitest';
import { createProcessSignaler } from './signal-process.js';

const errno = (code: string) => Object.assign(new Error(code), { code });

describe('signalling a process', () => {
  it('sends SIGTERM, or SIGKILL when forced, to that pid alone', async () => {
    const sent: unknown[][] = [];
    const signal = createProcessSignaler({ platform: 'darwin', kill: (pid, name) => { sent.push([pid, name]); }, run: async () => 0 });
    expect(await signal(4242, false)).toBe('sent');
    expect(await signal(4242, true)).toBe('sent');
    expect(sent).toEqual([[4242, 'SIGTERM'], [4242, 'SIGKILL']]);
  });
  it('tells a process that is not there from one it is not allowed to signal', async () => {
    const failing = (code: string) => createProcessSignaler({ platform: 'linux', kill: () => { throw errno(code); }, run: async () => 0 });
    expect(await failing('ESRCH')(5, false)).toBe('gone');
    expect(await failing('EPERM')(5, false)).toBe('denied');
    expect(await failing('EINVAL')(5, true)).toBe('denied');
  });
  it('never signals pid 0, a negative pid or a fraction, which would address a group or everything', async () => {
    const sent: unknown[] = [];
    const signal = createProcessSignaler({ platform: 'linux', kill: pid => { sent.push(pid); }, run: async () => 0 });
    for (const pid of [0, -1, 1.5, Number.NaN]) expect(await signal(pid, true)).toBe('denied');
    expect(sent).toEqual([]);
  });
  it('uses taskkill by pid on Windows, with /F only when forced', async () => {
    const calls: string[] = [];
    const signal = createProcessSignaler({ platform: 'win32', kill: () => { throw new Error('not on Windows'); }, run: async (command, args) => { calls.push([command, ...args].join(' ')); return 0; } });
    expect(await signal(77, false)).toBe('sent');
    expect(await signal(77, true)).toBe('sent');
    expect(calls).toEqual(['taskkill /PID 77', 'taskkill /PID 77 /F']);
  });
  it('reads the taskkill exit code on Windows: 128 is gone, anything else is denied', async () => {
    const exits = (code: number | 'throws') => createProcessSignaler({ platform: 'win32', kill: () => undefined, run: async () => { if (code === 'throws') throw new Error('x'); return code; } });
    expect(await exits(128)(77, false)).toBe('gone');
    expect(await exits(1)(77, false)).toBe('denied');
    expect(await exits('throws')(77, false)).toBe('denied');
  });
});
