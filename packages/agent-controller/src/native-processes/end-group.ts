/**
 * Ending a native process: SIGTERM to its process group, then SIGKILL once `graceMs` passed without it exiting, so what the CLI started under it (tool
 * shells, MCP servers) ends with it and nothing is left as an orphan.
 *
 * Contract.
 * - G1 A process that leads its own group (a session CLI is spawned detached) is signalled as the group; when the group cannot be signalled, the pid
 *   alone is.
 * - G2 It resolves `exited` when the process was already gone, `terminated` when it left after SIGTERM, `killed` after SIGKILL, and `alive` when even
 *   SIGKILL did not end it within `graceMs`. A pid under 2 is never signalled.
 *
 * Ports: kill, alive, the delay.
 */
export interface EndGroupPorts {
  kill(pid: number, signal: 'SIGTERM' | 'SIGKILL'): void;
  alive(pid: number): boolean;
  delay(ms: number): Promise<void>;
}
export type EndOutcome = 'exited' | 'terminated' | 'killed' | 'alive';

const POLL_MS = 100;

export async function endProcessGroup(ports: EndGroupPorts, pid: number, graceMs: number): Promise<EndOutcome> {
  if (!Number.isSafeInteger(pid) || pid < 2 || !ports.alive(pid)) return 'exited';
  const send = (signal: 'SIGTERM' | 'SIGKILL') => {
    try { ports.kill(-pid, signal); } catch { try { ports.kill(pid, signal); } catch { /* Already gone. */ } }
  };
  const gone = async () => {
    for (let waited = 0; waited < graceMs; waited += POLL_MS) {
      if (!ports.alive(pid)) return true;
      await ports.delay(Math.min(POLL_MS, graceMs - waited));
    }
    return !ports.alive(pid);
  };
  send('SIGTERM');
  if (await gone()) return 'terminated';
  send('SIGKILL');
  return await gone() ? 'killed' : 'alive';
}
