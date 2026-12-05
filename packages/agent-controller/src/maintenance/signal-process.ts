/**
 * Process signal: the one way a process of another program is signalled, on each platform.
 *
 * Contract. `createProcessSignaler(ports)(pid, force)` resolves `sent`, `gone` or `denied`.
 * - POSIX: SIGTERM, or SIGKILL when `force`, to that pid alone (never a group). `ESRCH` is `gone`, `EPERM` is `denied`; any other failure is `denied`.
 * - Windows: `taskkill /PID <pid>`, with `/F` when `force`; exit 0 is `sent`, exit 128 ("not found") is `gone`, anything else is `denied`.
 * - The pid must be a positive integer; anything else is `denied` before any signal, so 0 or a negative pid can never address a group or every process.
 *
 * Ports: platform, kill, run. Mutable state: none.
 */
export interface ProcessSignalerPorts {
  platform: NodeJS.Platform;
  kill(pid: number, signal: 'SIGTERM' | 'SIGKILL'): void;
  /** Resolves the exit code of the command. */
  run(command: string, args: readonly string[]): Promise<number>;
}

export function createProcessSignaler(ports: ProcessSignalerPorts) {
  return async (pid: number, force: boolean): Promise<'sent' | 'gone' | 'denied'> => {
    if (!Number.isInteger(pid) || pid < 1) return 'denied';
    if (ports.platform === 'win32') {
      const code = await ports.run('taskkill', force ? ['/PID', String(pid), '/F'] : ['/PID', String(pid)]).catch(() => -1);
      return code === 0 ? 'sent' : code === 128 ? 'gone' : 'denied';
    }
    try { ports.kill(pid, force ? 'SIGKILL' : 'SIGTERM'); return 'sent'; }
    catch (error) { return (error as NodeJS.ErrnoException).code === 'ESRCH' ? 'gone' : 'denied'; }
  };
}
