import { execFile } from 'node:child_process';
import { basename } from 'node:path';
import { promisify } from 'node:util';
import { HOST_STATUS_PROCESS_LIMIT, type HostStatus } from '@orchardworks/agent-remote-protocol';

export interface ProcessRow { pid: number; ppid: number; /** Who runs it: the user id, or on Windows the session; only compared, never sent. */ owner?: string; /** When it started, in milliseconds since the epoch: with the pid it tells a process from a later one that reused the pid. */ started?: number; /** Windows: the executable's full path, where `command` is the name. */ path?: string; /** Cores' worth: 1 is one full core. */ cpu: number; /** Resident bytes. */ memory: number; command: string; /** Cumulative processor seconds, where the platform gives them; two readings give the current figure. */ seconds?: number }
type HostProcesses = NonNullable<HostStatus['processes']>;

/** `ps -axo pid=,ppid=,pcpu=,rss=,command=`: one process per line, RSS in kilobytes. */
export function parsePosixProcesses(output: string): ProcessRow[] {
  return output.split('\n').flatMap(line => {
    const match = /^\s*(\d+)\s+(\d+)\s+([\d.]+)\s+(\d+)\s+(.+?)\s*$/.exec(line);
    return match ? [{ pid: Number(match[1]), ppid: Number(match[2]), cpu: Number(match[3]) / 100, memory: Number(match[4]) * 1024, command: match[5]! }] : [];
  });
}

/** PowerShell lines `pid,ppid,cpuPercent,workingSetBytes,name`. */
export function parseWindowsProcesses(output: string): ProcessRow[] {
  return output.split('\n').flatMap(line => {
    const match = /^\s*(\d+),(\d+),([\d.]*),(\d*),(.+?)\s*$/.exec(line);
    return match ? [{ pid: Number(match[1]), ppid: Number(match[2]), cpu: Number(match[3] || 0) / 100, memory: Number(match[4] || 0), command: match[5]! }] : [];
  });
}

const PROVIDERS = ['claude', 'codex', 'opencode', 'copilot', 'pi'];
const INTERPRETERS = /^(node|python3?|bun|deno)(\.exe)?$/i;

function name(command: string): string {
  const [first = '', second = ''] = command.split(/\s+/);
  const program = basename(first).replace(/\.exe$/i, '');
  return INTERPRETERS.test(basename(first)) && second && !second.startsWith('-') ? basename(second) : program;
}

function describeTree(command: string): Pick<HostProcesses[number], 'kind' | 'label' | 'providerId'> {
  const label = name(command), lower = command.toLowerCase();
  const providerId = PROVIDERS.find(provider => label.toLowerCase().startsWith(provider));
  if (providerId === 'codex' && lower.includes('app-server')) return { kind: 'daemon', label, providerId };
  if (lower.includes('mcp') || (providerId === 'opencode' && /\bserve\b/.test(lower))) return { kind: 'server', label, ...(providerId ? { providerId } : {}) };
  return { kind: 'session', label, ...(providerId ? { providerId } : {}) };
}

const childrenOf = (rows: readonly ProcessRow[]) => {
  const children = new Map<number, ProcessRow[]>();
  for (const row of rows) children.set(row.ppid, [...children.get(row.ppid) ?? [], row]);
  return children;
};
const treeTotals = (children: Map<number, ProcessRow[]>, root: ProcessRow, seen = new Set<number>()): { cpu: number; memory: number } => {
  seen.add(root.pid);
  return (children.get(root.pid) ?? []).filter(child => !seen.has(child.pid)).reduce((sum, child) => {
    const below = treeTotals(children, child, seen);
    return { cpu: sum.cpu + below.cpu, memory: sum.memory + below.memory };
  }, { cpu: root.cpu, memory: root.memory });
};

/** A session this Controller started, with the process id its provider recorded for it. */
export interface SessionProcess { providerId: string; nativeSessionId: string; title?: string; pid: number }
export interface SessionFigure { providerId: string; nativeSessionId: string; title?: string; cpu: number; memory: number }

/**
 * The CPU (cores' worth) and resident memory of each session's process tree, from the whole process table and the pids the providers
 * recorded. Only those trees are read: no other row of the table is named, kept or returned. A session whose process is gone has no figure.
 */
export function sessionFigures(rows: readonly ProcessRow[], sessions: readonly SessionProcess[]): SessionFigure[] {
  const children = childrenOf(rows), byPid = new Map(rows.map(row => [row.pid, row] as const));
  return sessions.flatMap(session => {
    const root = byPid.get(session.pid);
    if (!root) return [];
    const { cpu, memory } = treeTotals(children, root);
    return [{ providerId: session.providerId, nativeSessionId: session.nativeSessionId, ...(session.title ? { title: session.title } : {}), cpu, memory }];
  });
}

/** The Controller itself, then each child it runs with its whole process tree summed, largest memory first. */
export function summarizeProcesses(rows: readonly ProcessRow[], controllerPid: number): HostProcesses {
  const children = childrenOf(rows);
  const tree = (root: ProcessRow) => treeTotals(children, root);
  const self = rows.find(row => row.pid === controllerPid);
  const entries: HostProcesses = [
    ...self ? [{ kind: 'controller' as const, label: 'controller', cpu: self.cpu, memory: self.memory }] : [],
    ...(children.get(controllerPid) ?? []).filter(child => child.pid !== controllerPid).map(child => ({ ...describeTree(child.command), ...tree(child) })),
  ];
  return entries.sort((a, b) => b.memory - a.memory).slice(0, HOST_STATUS_PROCESS_LIMIT);
}

const WINDOWS_SCRIPT = '$c=@{}; Get-CimInstance Win32_PerfFormattedData_PerfProc_Process | % { $c[[int]$_.IDProcess]=$_.PercentProcessorTime }; '
  + 'Get-CimInstance Win32_Process | % { "$($_.ProcessId),$($_.ParentProcessId),$($c[[int]$_.ProcessId]),$($_.WorkingSetSize),$($_.Name)" }';
const execute = promisify(execFile);

export interface HostProcessSources {
  platform?: NodeJS.Platform;
  /** The Controller's own process id. */
  pid?: number;
  run?(command: string, args: readonly string[]): Promise<string>;
}

/** The whole process table with one bounded command; empty on a platform or failure it cannot read. */
export async function readProcessRows(sources: HostProcessSources = {}): Promise<ProcessRow[]> {
  const platform = sources.platform ?? process.platform;
  const run = sources.run ?? (async (command: string, args: readonly string[]) => (await execute(command, [...args], { timeout: 5_000, maxBuffer: 16 * 1024 * 1024 })).stdout);
  try {
    if (platform === 'darwin' || platform === 'linux') return parsePosixProcesses(await run('ps', ['-axo', 'pid=,ppid=,pcpu=,rss=,command=']));
    if (platform === 'win32') return parseWindowsProcesses(await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_SCRIPT]));
  } catch { /* A process list that cannot be read is an empty one. */ }
  return [];
}

/** Reads the process list with one bounded command; a platform or failure it cannot read yields nothing. */
export function createHostProcessReader(sources: HostProcessSources = {}) {
  const platform = sources.platform ?? process.platform, pid = sources.pid ?? process.pid;
  const run = sources.run ?? (async (command: string, args: readonly string[]) => (await execute(command, [...args], { timeout: 5_000, maxBuffer: 16 * 1024 * 1024 })).stdout);
  return {
    async read(): Promise<HostProcesses | undefined> {
      try {
        if (platform === 'darwin' || platform === 'linux') return summarizeProcesses(parsePosixProcesses(await run('ps', ['-axo', 'pid=,ppid=,pcpu=,rss=,command='])), pid);
        if (platform === 'win32') return summarizeProcesses(parseWindowsProcesses(await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_SCRIPT])), pid);
      } catch { /* A process list that cannot be read leaves processes out of the status. */ }
      return undefined;
    },
  };
}
