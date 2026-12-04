import type { EndProcessRequest, EndProcessResult, HostActionEntry, HostMaintenanceRefusal } from '@orchardworks/agent-remote-protocol';
import type { TrackedProcess } from './types.js';

/**
 * End a stuck session process: SIGTERM, then SIGKILL after a grace, of a native process this Controller started and still tracks, and nothing else. The kill is the provider's
 * (`AgentHostDirectory.endNativeProcess`), the one the forced dispose uses, so the runtime is forgotten with its process.
 *
 * Contract. `request({ pid } | { address })` answers `{ status, body }`.
 * - A pid is accepted only when it is in the Controller's own table of tracked native processes, matched with the session that owns it; the Controller's own pid, any other
 *   pid and a process whose record says it is no longer running are refused 409 (`process_not_owned`, `session_not_running`) before any signal.
 * - An address that is not `<host>/<provider>/<session>` is 400 `invalid_target`; one with no running native process is 409 `session_not_running`.
 * - After the process is gone the session is released, so the next open resumes it from its transcript; a release that fails does not turn the end into a failure.
 * - A process that outlives SIGKILL and its grace is 409 `process_survived` and the session is left as it was.
 * - Every answer is recorded in the action history in words that name no command, path or environment.
 *
 * Ports: tracked, end, release, record, graceMs. Mutable state: none.
 */
export interface EndProcessPorts {
  tracked(): Promise<TrackedProcess[]>;
  /** Ends the process of that session's runtime by the provider and forgets the runtime; rejects when the process cannot be confirmed gone. */
  end(process: TrackedProcess, graceMs: number): Promise<'exited' | 'terminated' | 'killed'>;
  release(process: TrackedProcess): Promise<void>;
  record(entry: { outcome: HostActionEntry['outcome']; summary: string }): Promise<void>;
  graceMs: number;
}
export type MaintenanceAnswer = { status: number; body: unknown };

export function createEndProcess(ports: EndProcessPorts) {
  const refuse = async (status: number, code: HostMaintenanceRefusal['code'], error: string, outcome: 'refused' | 'failed' = 'refused'): Promise<MaintenanceAnswer> => {
    await ports.record({ outcome, summary: error });
    return { status, body: { code, error } satisfies HostMaintenanceRefusal };
  };
  return {
    async request(target: EndProcessRequest): Promise<MaintenanceAnswer> {
      const tracked = await ports.tracked();
      let found: TrackedProcess | undefined;
      if ('pid' in target) {
        found = tracked.find(item => item.pid === target.pid);
        if (!found || target.pid === process.pid) return refuse(409, 'process_not_owned', `Process ${target.pid} is not one this Controller started.`);
      } else {
        if (!/^[^/\s]{1,128}\/[^/\s]{1,64}\/[^/\s]{1,200}$/.test(target.address)) return refuse(400, 'invalid_target', 'The address is not <host>/<provider>/<session>.');
        found = tracked.find(item => item.address === target.address);
        if (!found) return refuse(409, 'session_not_running', 'That session has no native process running.');
      }
      if (!found.alive) return refuse(409, 'session_not_running', 'That session has no native process running.');
      let outcome: EndProcessResult['outcome'];
      try { outcome = await ports.end(found, ports.graceMs); }
      catch { return refuse(409, 'process_survived', `Process ${found.pid} did not end after SIGKILL.`, 'failed'); }
      try { await ports.release(found); } catch { /* The process is gone; the next open attaches the session again either way. */ }
      await ports.record({ outcome: 'completed', summary: `Ended process ${found.pid} of ${found.providerId} session ${found.nativeSessionId.slice(0, 8)} (${outcome}); the session is released.` });
      return { status: 200, body: { pid: found.pid, address: found.address, outcome, released: true } satisfies EndProcessResult };
    },
  };
}
