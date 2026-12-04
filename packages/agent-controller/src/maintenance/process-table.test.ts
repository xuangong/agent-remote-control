import { describe, expect, it } from 'vitest';
import { parseProcStat, parsePsTable, readProcessTable } from './process-table.js';

const DARWIN = `    1     0   0.0   9000     1:10.20 /sbin/launchd
  100     1   1.5  20000     0:10.00 /usr/local/bin/node
  300     1  40.0 800000   300:00.00 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome
  301   300  30.0 400000   100:00.50 /Applications/Google Chrome.app/Contents/Frameworks/Helper (Renderer).app/Contents/MacOS/Helper (Renderer)
nonsense
`;
const LINUX = `    1     0  0.0   9000 00:01:10 systemd
  100     1  1.5  20000 00:00:10 node
  300     1 40.0 800000 05:00:00 chrome
`;
const WINDOWS = `4,0,0,100000,System
100,4,15,20000000,node.exe
300,4,160,800000000,chrome.exe
`;

describe('the process table', () => {
  it('reads macOS ps with the executable path and the processor time to the hundredth of a second, and never a command line', () => {
    const rows = parsePsTable(DARWIN);
    expect(rows).toHaveLength(4);
    expect(rows[3]).toEqual({ pid: 301, ppid: 300, cpu: 0.3, memory: 400_000 * 1024, command: '/Applications/Google Chrome.app/Contents/Frameworks/Helper (Renderer).app/Contents/MacOS/Helper (Renderer)', seconds: 6000.5 });
  });
  it('reads the processor time of a Linux process from /proc/<pid>/stat, to the tick', () => {
    expect(parseProcStat('300 (chrome (x) y) S 1 300 300 0 -1 4194560 100 0 0 0 1234 567 0 0 20 0 1 0 100 1000 100 18446744073709551615')).toBeCloseTo(18.01);
    expect(parseProcStat('garbage')).toBeUndefined();
  });
  it('runs one ps per read on macOS, and on Linux the same ps with /proc readings over its whole-second time', async () => {
    const calls: string[][] = [];
    const run = async (command: string, args: readonly string[]) => { calls.push([command, ...args]); return command === 'ps' ? (calls.length === 1 ? DARWIN : LINUX) : WINDOWS; };
    const readFile = async (path: string) => { if (path === '/proc/300/stat') return '300 (chrome) S 1 300 300 0 -1 4194560 100 0 0 0 200 55 0 0 20 0 1 0 100 1000 100 1844'; throw new Error('gone'); };
    expect((await readProcessTable({ platform: 'darwin', run, readFile }))[2]).toMatchObject({ pid: 300, seconds: 18_000 });
    const linux = await readProcessTable({ platform: 'linux', run, readFile });
    expect(linux.find(row => row.pid === 300)).toMatchObject({ command: 'chrome', seconds: 2.55 });
    expect(linux.find(row => row.pid === 100)).toMatchObject({ seconds: 10 });
    expect(calls.filter(call => call[0] === 'ps')).toHaveLength(2);
    expect(calls.every(call => !call.join(' ').includes('command'))).toBe(true);
  });
  it('reads Windows from one PowerShell command, whose figure is already the current one', async () => {
    const calls: string[] = [];
    const rows = await readProcessTable({ platform: 'win32', run: async command => { calls.push(command); return WINDOWS; }, readFile: async () => '' });
    expect(calls).toEqual(['powershell.exe']);
    expect(rows.find(row => row.pid === 300)).toMatchObject({ command: 'chrome.exe', cpu: 1.6 });
    expect(rows.every(row => row.seconds === undefined)).toBe(true);
  });
  it('is empty on a failure or a platform it cannot read', async () => {
    expect(await readProcessTable({ platform: 'darwin', run: async () => { throw new Error('no ps'); }, readFile: async () => '' })).toEqual([]);
    expect(await readProcessTable({ platform: 'freebsd', run: async () => DARWIN, readFile: async () => '' })).toEqual([]);
  });
});
