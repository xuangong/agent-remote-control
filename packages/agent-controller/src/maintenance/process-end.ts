/**
 * Process end: the one way this Controller ends a process it owns, by pid.
 *
 * Contract.
 * - `endProcess(pid, graceMs, ports)` signals only that pid: SIGTERM, then SIGKILL once `graceMs` passed without an exit; on Windows a tree kill of that pid
 *   alone (`taskkill /PID n /T /F`), which also ends what runs under it. It never signals a group, a name or any other pid.
 * - It resolves `exited` (already gone, nothing signalled), `terminated` (left after SIGTERM) or `killed` (left after SIGKILL or the tree kill).
 * - It rejects with `ProcessSurvivedError` when the pid is still there one grace after the last signal, and with a plain error for a value that is not a process id.
 * - Whether the pid is one this Controller may end is decided by the caller; this module checks only that it is a plain process id.
 *
 * Ports: platform, now, sleep, alive, signal, treeKill. Mutable state: none.
 */
export class ProcessSurvivedError extends Error {
  constructor(readonly pid: number) { super(`Process ${pid} did not end after SIGKILL.`); this.name = 'ProcessSurvivedError'; }
}

export interface ProcessEndPorts {
  platform: NodeJS.Platform;
  now(): number;
  sleep(ms: number): Promise<void>;
  alive(pid: number): boolean;
  /** Throws when the process is already gone. */
  signal(pid: number, signal: 'SIGTERM' | 'SIGKILL'): void;
  treeKill(pid: number): Promise<void>;
}

const POLL_MS = 100;

export async function endProcess(pid: number, graceMs: number, ports: ProcessEndPorts): Promise<'exited' | 'terminated' | 'killed'> {
  if (!Number.isInteger(pid) || pid < 1 || pid > 4_194_304) throw new Error('Not a process id.');
  if (!ports.alive(pid)) return 'exited';
  const gone = async (): Promise<boolean> => {
    const until = ports.now() + graceMs;
    while (ports.alive(pid)) {
      if (ports.now() >= until) return false;
      await ports.sleep(POLL_MS);
    }
    return true;
  };
  const send = (signal: 'SIGTERM' | 'SIGKILL') => { try { ports.signal(pid, signal); } catch { /* Gone between the check and the signal. */ } };
  if (ports.platform === 'win32') {
    await ports.treeKill(pid);
    if (await gone()) return 'killed';
    throw new ProcessSurvivedError(pid);
  }
  send('SIGTERM');
  if (await gone()) return 'terminated';
  send('SIGKILL');
  if (await gone()) return 'killed';
  throw new ProcessSurvivedError(pid);
}

/** The real ports: process signals, and `taskkill` on Windows. */
export function systemProcessEndPorts(run: (command: string, args: string[]) => Promise<void>): ProcessEndPorts {
  return {
    platform: process.platform, now: Date.now, sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
    alive(pid) { try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; } },
    signal: (pid, signal) => { process.kill(pid, signal); },
    treeKill: pid => run('taskkill', ['/PID', String(pid), '/T', '/F']),
  };
}
