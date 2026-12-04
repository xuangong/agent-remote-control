import type { HostActionEntry, HostMaintenanceRefusal, RestartAccepted, RestartRequest } from '@orchardworks/agent-remote-protocol';
import type { MaintenanceAnswer } from './end-process.js';
import type { Supervisor } from './types.js';

/**
 * Restart the Controller through its service manager.
 *
 * Contract. `request({ operationId })` answers `{ status, body }`.
 * - It restarts only a Controller with a supervisor (launchd, systemd --user, the Windows startup job). Run in the foreground nothing would start it again, so it is refused
 *   409 `unsupervised` with that reason, and nothing is stopped.
 * - Accepted, it closes admission to new work at once (`beginDrain`, as an update does) so running sessions are told "updating" instead of being cut off, records the
 *   action as `accepted`, answers 202, and after `delayMs` (the answer must leave first) exits cleanly through the host's own shutdown, which stops native CLIs and keeps
 *   Claude and Codex sessions resumable. The service manager starts the Controller again; on Windows a replacement that waits for this process is arranged first.
 * - The same `operationId` is the same restart (the first answer again); another while one is pending, or while the Controller is already stopping, is 409 `restart_pending`.
 * - If the replacement cannot be arranged, admission reopens, the action is recorded `failed` and a later request may try again.
 * - The history entry becomes `completed` when the next Controller starts (`settleRestarts` in the action history).
 *
 * Ports: supervisor, beginDrain, cancelDrain, exit, record, update, later, startedAt, delayMs. Mutable state: the pending operation.
 */
export interface RestartPorts {
  supervisor?: Supervisor;
  beginDrain(): boolean;
  cancelDrain(): void;
  /** The host's clean shutdown, then the end of the process. */
  exit(): void;
  record(entry: { outcome: HostActionEntry['outcome']; summary: string }): Promise<string>;
  update(id: string, patch: { outcome: HostActionEntry['outcome']; summary?: string }): Promise<void>;
  later(ms: number, run: () => void): void;
  startedAt: number;
  delayMs: number;
}

export function createRestart(ports: RestartPorts) {
  let pending: { operationId: string; answer: MaintenanceAnswer } | undefined;
  const refuse = (code: HostMaintenanceRefusal['code'], error: string): MaintenanceAnswer => ({ status: 409, body: { code, error } satisfies HostMaintenanceRefusal });
  return {
    async request(request: RestartRequest): Promise<MaintenanceAnswer> {
      const { supervisor } = ports;
      if (!supervisor) {
        const error = 'This Controller runs in the foreground, so nothing would start it again. Start it with agent-remote-controller start, then restart it.';
        await ports.record({ outcome: 'refused', summary: 'Restart refused: the Controller runs in the foreground.' });
        return refuse('unsupervised', error);
      }
      if (pending) return pending.operationId === request.operationId ? pending.answer : refuse('restart_pending', 'A restart is already under way.');
      if (!ports.beginDrain()) return refuse('restart_pending', 'The Controller is already stopping.');
      const id = await ports.record({ outcome: 'accepted', summary: `Restarting through ${supervisor.kind}.` });
      const answer: MaintenanceAnswer = { status: 202, body: { operationId: request.operationId, supervisor: supervisor.kind, startedAt: ports.startedAt } satisfies RestartAccepted };
      pending = { operationId: request.operationId, answer };
      ports.later(ports.delayMs, () => {
        void (async () => {
          try {
            await supervisor.relaunchAfterExit?.();
            ports.exit();
          } catch {
            pending = undefined; ports.cancelDrain();
            await ports.update(id, { outcome: 'failed', summary: 'The restart could not be arranged; the Controller keeps running.' }).catch(() => undefined);
          }
        })();
      });
      return answer;
    },
  };
}
