// The maintenance actions of the Studio Mac in the `settings-page` fixture, over in-memory state: `?maintenance=1` declares them; `memory=low` has the machine nearly out of
// memory; `live=1` answers each read with the next step of a scripted series (the session stays within a few points of Chrome for four reads, then clearly passes it) and keeps the history; a
// read counter is kept on `window.machineReads`; `endProgram=1` also declares ending a program (Chrome can be ended, WindowServer cannot), with `warn=1` Chrome may carry the owner's connection, and
// `endProgramRefused=1` has the Controller refuse it as a system program; `restart=foreground` makes the Controller refuse to restart. A restart takes the Controller away for two reads, then it reports a later start.
import type { HostActionEntry, MachineStatus } from '@orchardworks/agent-remote-protocol';
import { DirectoryError } from '../../src/kernel/directory-client.js';
import type { HostPairingService, RemoteHost } from '../../src/kernel/remote-host.js';
import { bundle, history as recorded, lowMemoryStatus, status as measured } from './maintenance-data.js';

export function installMaintenance(service: HostPairingService, hosts: RemoteHost[], params: URLSearchParams): void {
  // Without the parameter the Controller is an older one: the page has the methods but the Host does not declare the capability.
  const mac = hosts.find(candidate => candidate.id === 'mac')!;
  if (params.has('maintenance')) hosts.splice(hosts.indexOf(mac), 1, { ...mac, maintenance: true, ...(params.has('endProgram') ? { endProgram: true as const } : {}) });
  let status: MachineStatus = params.get('memory') === 'low' ? lowMemoryStatus() : structuredClone(measured);
  if (params.has('endProgram')) status.programs = status.programs.map(program => program.name === 'Google Chrome' ? { ...program, endable: true, ...(params.has('warn') ? { warns: 'connection' as const } : {}) } : program.name === 'WindowServer' ? { ...program, endable: false } : program);
  let history: HostActionEntry[] = structuredClone(recorded.entries);
  let away = 0, startedAt = status.controller.startedAt;
  const live = params.get('live') === '1';
  const scripted = { session: [0.15, 0.18, 0.16, 0.19, 0.19, 0.40, 0.42, 0.44, 0.40, 0.41], chrome: [0.20, 0.20, 0.21, 0.19, 0.20, 0.20, 0.19, 0.20, 0.20, 0.21] };
  const series: Record<string, Array<number | null>> = {}, at: number[] = [], cpuSeries: number[] = [], memorySeries: number[] = [];
  let step = 0;
  const FIRST_AT = 1_796_300_000_000, SEEDED = 40;
  // A curve is there from the first read, as it is on a Controller that was already being watched.
  const seed = () => {
    for (let index = 0; index < SEEDED; index++) {
      at.push(FIRST_AT - (SEEDED - index) * 2000);
      const wave = Math.sin(index / 5);
      cpuSeries.push(0.45 + 0.18 * wave); memorySeries.push(Math.round(status.memory.total * (0.9 + 0.04 * Math.sin(index / 7))));
      for (const [key, base, swing] of [['controller', 0.01, 0.005], ['p5151', 0.16, 0.05], ['a3f9c2d10', 0.2, 0.04], ['a77b0e450', 0.05, 0.03], ['a0c5d8e20', 0.01, 0.005], ['others', 0.1, 0.04]] as const) (series[key] ??= []).push(Math.max(0, base + swing * wave));
    }
  };
  if (live) seed();
  const liveStatus = (): MachineStatus => {
    const index = Math.min(step, scripted.session.length - 1);
    const base = structuredClone(status);
    base.processes = base.processes.map(process => process.pid === 5151 ? { ...process, cpu: scripted.session[index]! } : process);
    base.programs = base.programs.map(program => program.name === 'Google Chrome' ? { ...program, cpu: scripted.chrome[index]! } : program);
    const listed = [...base.processes, ...base.programs].reduce((sum, row) => sum + row.cpu, 0);
    base.cpu = { usage: Math.min(1, listed + 0.15), basis: 'current' };
    base.others = { ...base.others, cpu: Math.round((base.cpu.usage - listed) * 1000) / 1000 };
    at.push(FIRST_AT + step * 2000); cpuSeries.push(base.cpu.usage); memorySeries.push(base.memory.used);
    for (const row of [...base.processes.map(process => process.kind === 'controller' ? 'controller' : `p${process.pid}`), ...base.programs.map(program => program.key)]) {
      const cpu = base.processes.find(process => (process.kind === 'controller' ? 'controller' : `p${process.pid}`) === row)?.cpu ?? base.programs.find(program => program.key === row)!.cpu;
      (series[row] ??= []).push(cpu);
    }
    (series.others ??= []).push(base.others.cpu);
    step += 1;
    return { ...base, history: { intervalMs: 2000, at: [...at], cpu: [...cpuSeries], memory: [...memorySeries], rows: Object.fromEntries(Object.entries(series).map(([key, values]) => [key, [...values]])) } };
  };
  const note = (action: HostActionEntry['action'], outcome: HostActionEntry['outcome'], noted: HostActionEntry['note']) => { history = [{ id: `act-fixture-${history.length}`, action, at: Date.now(), outcome, note: noted }, ...history]; };
  Object.assign(service, {
    machineStatus: async (_hostId: string, options: { record?: boolean; watch?: boolean } = {}) => {
      (window as unknown as { machineReads?: number }).machineReads = ((window as unknown as { machineReads?: number }).machineReads ?? 0) + 1;
      if (away > 0) { away -= 1; throw new DirectoryError('The computer is away.', 'host_offline', 503); }
      if (options.record) note('status', 'completed', { code: 'status_read' });
      const warm = params.get('warm') === 'off' ? { enabled: false, limit: 0, warm: 0, starting: 0, capped: 0 } : params.get('warm') ? { enabled: true, limit: 8, warm: 5, starting: 2, capped: 1 } : undefined;
      return { ...(live ? liveStatus() : status), controller: { ...status.controller, startedAt }, ...(warm ? { warm } : {}) };
    },
    restartController: async (_hostId: string, operationId: string) => {
      if (params.get('restart') === 'foreground') { note('restart', 'refused', { code: 'restart_unsupervised' }); throw new DirectoryError('This Controller runs in the foreground.', 'unsupervised', 409); }
      const accepted = { operationId, supervisor: 'launchd' as const, startedAt };
      note('restart', 'accepted', { code: 'restart_started', supervisor: 'launchd' });
      away = 1; startedAt += 60_000;
      return accepted;
    },
    endProcess: async (_hostId: string, target: { pid?: number; address?: string }) => {
      const found = status.processes.find(process => process.endable && (process.pid === target.pid || process.address === target.address));
      if (!found) throw new DirectoryError('Process is not one this Controller started.', 'process_not_owned', 409);
      status = { ...status, processes: status.processes.filter(process => process !== found), memory: { ...status.memory, used: status.memory.used - found.rss, free: status.memory.free + found.rss } };
      note('end_process', 'completed', { code: 'end_done', pid: found.pid, provider: found.providerId ?? 'claude', session: (found.address ?? '').split('/').pop()!.slice(0, 8), ended: 'killed' });
      return { pid: found.pid, address: found.address!, outcome: 'killed' as const, released: true as const };
    },
    endProgram: async (_hostId: string, group: string) => {
      const found = status.programs.find(program => program.key === group && program.endable);
      if (!found) throw new DirectoryError('That program is not running any more.', 'program_not_found', 409);
      if (params.has('endProgramRefused')) { note('end_program', 'refused', { code: 'program_protected', program: found.name }); throw new DirectoryError('This program is part of the system.', 'program_protected', 409); }
      status = { ...status, programs: status.programs.filter(program => program !== found), memory: { ...status.memory, used: status.memory.used - found.rss, free: status.memory.free + found.rss } };
      const counts = { stopped: found.count - 3, forced: 2, gone: 1, refused: 0, survived: 0 };
      note('end_program', 'completed', { code: 'program_ended', program: found.name, count: found.count, ...counts });
      return { name: found.name, processes: found.count, ...counts };
    },
    diagnosticsBundle: async () => { note('diagnostics', 'completed', { code: 'diagnostics_built', bytes: bundle.bytes, shortened: bundle.shortened.length }); return bundle; },
    actionHistory: async () => ({ entries: history }),
  } satisfies Partial<HostPairingService>);
}
