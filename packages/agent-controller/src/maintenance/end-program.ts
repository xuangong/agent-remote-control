import type { EndProgramRequest, EndProgramResult, HostActionEntry, HostActionNote, HostMaintenanceRefusal } from '@orchardworks/agent-remote-protocol';
import type { ProcessRow } from '../host-processes.js';
import type { MaintenanceAnswer } from './end-process.js';
import { groupPrograms, isSamplingCommand, programKey } from './program-groups.js';
import { controllerKin, programVerdict } from './program-protection.js';

/**
 * End a program: every process of one program group of the machine's latest sample, asked to stop and then stopped by force, and nothing else.
 *
 * Contract. `request({ group })` answers `{ status, body }`.
 * - The group is a key of the latest sample (`programKey(name, 'other')`): the processes of one program that are not the Controller's. No pid, name or path comes from the caller.
 * - A group the sample does not have is 409 `program_not_found`. A key of the Controller's own helpers, and a group `programVerdict` refuses (system, Controller's kin, another user's), is 409 with that
 *   verdict's code and nothing is signalled.
 * - Each process is checked again against a fresh process table right before it is signalled: the same pid with the same executable and the same start time. A pid that is no longer that process
 *   (gone, or reused by another) is counted `gone` and never signalled. A process whose start time is unknown cannot be told from a successor and is counted `refused`.
 * - Then the polite signal to all verified processes (SIGTERM; `taskkill /PID` on Windows). After `graceMs` those still the same process get the forced signal (SIGKILL; `/F`), checked again first.
 *   A process the platform does not permit us to signal is `refused`; one still there `forceWaitMs` after the forced signal is `survived`.
 * - The answer is `EndProgramResult`: counts of processes that `stopped` on the polite signal, needed `forced`, were `gone`, were `refused` and `survived`, adding up to `processes`.
 * - The action is recorded as a note code with the program's name and the counts, never a command line.
 *
 * Ports: platform, controllerPid, sample, trackedPids, table, signal, sleep, record. Mutable state: none.
 */
export interface EndProgramPorts {
  platform: NodeJS.Platform;
  controllerPid: number;
  /** The rows of the latest machine sample, or undefined before the first one. */
  sample(): readonly ProcessRow[] | undefined;
  trackedPids(): Promise<number[]>;
  /** A fresh read of the process table. */
  table(): Promise<readonly ProcessRow[]>;
  /** `sent`: the signal was delivered; `gone`: there is no such process; `denied`: the platform does not let this user signal it. */
  signal(pid: number, force: boolean): Promise<'sent' | 'gone' | 'denied'>;
  sleep(ms: number): Promise<void>;
  record(entry: { outcome: HostActionEntry['outcome']; note: HostActionNote }): Promise<void>;
  graceMs: number;
  pollMs: number;
  forceWaitMs: number;
}

const same = (a: ProcessRow, b: ProcessRow) => a.pid === b.pid && a.command === b.command && a.path === b.path && a.started === b.started;

export function createEndProgram(ports: EndProgramPorts) {
  const refuse = async (code: HostMaintenanceRefusal['code'], error: string, note: HostActionNote): Promise<MaintenanceAnswer> => {
    await ports.record({ outcome: 'refused', note });
    return { status: 409, body: { code, error } satisfies HostMaintenanceRefusal };
  };
  /** Which of these baseline processes are still that process in the table now. */
  const stillThere = async (processes: readonly ProcessRow[]): Promise<ProcessRow[]> => {
    const table = await ports.table();
    return processes.filter(process => table.some(row => same(row, process)));
  };
  return {
    async request(target: EndProgramRequest): Promise<MaintenanceAnswer> {
      const sampled = ports.sample();
      if (!sampled) return refuse('program_not_found', 'The machine has not been sampled yet.', { code: 'program_not_found' });
      const table = sampled.filter(row => !(row.ppid === ports.controllerPid && isSamplingCommand(row.command)));
      const trackedPids = await ports.trackedPids();
      const { trees } = controllerKin(table, ports.controllerPid, trackedPids);
      const found = groupPrograms(table.filter(row => !trees.has(row.pid)), ports.platform).find(group => programKey(group.name, 'other') === target.group);
      if (!found) {
        const helper = groupPrograms(table.filter(row => trees.has(row.pid)), ports.platform).find(group => programKey(group.name, 'helper') === target.group);
        if (helper) return refuse('program_controller', 'This program runs under the Controller. End a session process with end-process, or restart the Controller.', { code: 'program_controller', program: helper.name.slice(0, 120) });
        return refuse('program_not_found', 'That program is not running any more.', { code: 'program_not_found' });
      }
      const name = found.name.slice(0, 120);
      const verdict = programVerdict(found.rows, { platform: ports.platform, controllerPid: ports.controllerPid, table, trackedPids });
      if (!verdict.ok) return refuse(verdict.code, verdict.reason, { code: verdict.code, program: name });

      const counts = { stopped: 0, forced: 0, gone: 0, refused: 0, survived: 0 };
      // Identity is checked against a fresh table: only a process that is still the sampled one is signalled.
      const verified = await stillThere(found.rows.filter(row => row.started !== undefined));
      counts.refused += found.rows.filter(row => row.started === undefined).length;
      counts.gone += found.rows.length - counts.refused - verified.length;
      let pending: ProcessRow[] = [];
      for (const process of verified) {
        const result = await ports.signal(process.pid, false);
        if (result === 'sent') pending.push(process); else if (result === 'gone') counts.gone += 1; else counts.refused += 1;
      }
      for (let waited = 0; pending.length && waited < ports.graceMs; waited += ports.pollMs) {
        await ports.sleep(ports.pollMs);
        const left = await stillThere(pending);
        counts.stopped += pending.length - left.length;
        pending = left;
      }
      let forcing: ProcessRow[] = [];
      const alive = await stillThere(pending);
      counts.stopped += pending.length - alive.length;
      for (const process of alive) {
        const result = await ports.signal(process.pid, true);
        if (result === 'sent') forcing.push(process); else if (result === 'gone') counts.stopped += 1; else counts.refused += 1;
      }
      for (let waited = 0; forcing.length && waited < ports.forceWaitMs; waited += ports.pollMs) {
        await ports.sleep(ports.pollMs);
        const left = await stillThere(forcing);
        counts.forced += forcing.length - left.length;
        forcing = left;
      }
      counts.survived += forcing.length;
      const result: EndProgramResult = { name, processes: found.rows.length, ...counts };
      const outcome: HostActionEntry['outcome'] = counts.survived ? 'failed' : counts.stopped + counts.forced === 0 && counts.refused ? 'refused' : 'completed';
      await ports.record({ outcome, note: { code: 'program_ended', program: name, count: result.processes, ...counts } });
      return { status: 200, body: result };
    },
  };
}
