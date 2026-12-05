import type { ProcessRow } from '../host-processes.js';
import { parseCpuSeconds } from './cpu-delta.js';

/**
 * Process table: every process of the machine with its resident memory and, where the platform gives it, the cumulative processor seconds two readings can subtract.
 *
 * Contract. `readProcessTable(ports)` runs one command per call and returns `ProcessRow`s whose `command` is the executable path or name only, never its arguments.
 * - macOS: `ps -axo pid=,ppid=,uid=,pcpu=,rss=,time=,lstart=,comm=`; the processor time is the `time` column (to the hundredth of a second). `uid` becomes `owner` and `lstart` becomes `started`:
 *   they are compared, to tell one process from a later one that reused its pid and to tell the Controller's user's processes from another user's, and never sent anywhere.
 * - Linux: the same `ps`, then the processor time of each process from `/proc/<pid>/stat` (utime plus stime, 100 ticks a second), which has the precision `ps` lacks; a process that cannot be
 *   read keeps the `ps` time, which is whole seconds.
 * - Windows: one PowerShell command; `cpu` is the performance counter's instantaneous figure, so there are no cumulative seconds. `owner` is the session (`s<id>`), `started` the creation time,
 *   `command` the process name and `path` its executable's full path where there is one.
 * - A platform or a failure it cannot read yields an empty table.
 *
 * Ports: platform, a command runner, a file reader. Mutable state: none.
 */
export interface ProcessTablePorts {
  platform: NodeJS.Platform;
  run(command: string, args: readonly string[]): Promise<string>;
  readFile(path: string): Promise<string>;
}

/** The executable column (`comm`), never the command line: an argument, a token or a path of a person's work is not read at all. */
const PS_ARGS = ['-axo', 'pid=,ppid=,uid=,pcpu=,rss=,time=,lstart=,comm='] as const;
const WINDOWS_SCRIPT = '$c=@{}; Get-CimInstance Win32_PerfFormattedData_PerfProc_Process | % { $c[[int]$_.IDProcess]=$_.PercentProcessorTime }; '
  + 'Get-CimInstance Win32_Process | % { $s=\'\'; if($_.CreationDate){ $s=([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() }; '
  + '"$($_.ProcessId),$($_.ParentProcessId),$($c[[int]$_.ProcessId]),$($_.WorkingSetSize),$($_.SessionId),$s,$($_.Name),$($_.ExecutablePath)" }';
const CLOCK_TICKS_PER_SECOND = 100;

/** `ps` lines `pid ppid uid %cpu rss time start executable`; `cpu` is the running average as a fraction of one core, `start` is `ps`'s `lstart` ("Sat Dec  5 10:00:00 2026", local time, in the C locale). */
export function parsePsTable(output: string): ProcessRow[] {
  const timed = output.split('\n').flatMap(line => {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+([\d.]+)\s+(\d+)\s+(\S+)\s+([A-Z][a-z]{2}\s+[A-Z][a-z]{2}\s+\d{1,2}\s+\d\d:\d\d:\d\d\s+\d{4})\s+(.+?)\s*$/.exec(line);
    if (!match) return [];
    const seconds = parseCpuSeconds(match[6]!), started = Date.parse(match[7]!.replace(/\s+/g, ' '));
    return seconds === undefined ? [] : [{ pid: Number(match[1]), ppid: Number(match[2]), owner: match[3]!, cpu: Number(match[4]) / 100, memory: Number(match[5]) * 1024, command: match[8]!, seconds, ...(Number.isNaN(started) ? {} : { started }) }];
  });
  return timed;
}

/** PowerShell lines `pid,ppid,cpuPercent,workingSetBytes,sessionId,createdMs,name,path`; the path is the rest of the line and may be empty. */
export function parseWindowsTable(output: string): ProcessRow[] {
  return output.split('\n').flatMap(line => {
    const match = /^\s*(\d+),(\d+),([\d.]*),(\d*),(\d*),(\d*),([^,]+),(.*?)\s*$/.exec(line);
    return match ? [{ pid: Number(match[1]), ppid: Number(match[2]), owner: `s${match[5] || 0}`, cpu: Number(match[3] || 0) / 100, memory: Number(match[4] || 0), command: match[7]!,
      ...(match[6] ? { started: Number(match[6]) } : {}), ...(match[8] ? { path: match[8] } : {}) }] : [];
  });
}

/** The processor seconds of `/proc/<pid>/stat`: fields 14 and 15 (utime, stime) after the command name, which may itself hold spaces and brackets. */
export function parseProcStat(text: string): number | undefined {
  const rest = text.slice(text.lastIndexOf(')') + 2).split(' ');
  const [user, system] = [Number(rest[11]), Number(rest[12])];
  return Number.isFinite(user) && Number.isFinite(system) ? (user + system) / CLOCK_TICKS_PER_SECOND : undefined;
}

export async function readProcessTable(ports: ProcessTablePorts): Promise<ProcessRow[]> {
  try {
    if (ports.platform === 'darwin') return parsePsTable(await ports.run('ps', PS_ARGS));
    if (ports.platform === 'linux') {
      const rows = parsePsTable(await ports.run('ps', PS_ARGS));
      return await Promise.all(rows.map(async row => {
        const seconds = await ports.readFile(`/proc/${row.pid}/stat`).then(parseProcStat, () => undefined);
        return seconds === undefined ? row : { ...row, seconds };
      }));
    }
    if (ports.platform === 'win32') return parseWindowsTable(await ports.run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_SCRIPT]));
  } catch { /* A table that cannot be read is an empty one. */ }
  return [];
}
