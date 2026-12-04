// The maintenance actions of the Studio Mac in the `settings-page` fixture, over in-memory state: `?maintenance=1` declares them; `memory=low` has the machine nearly out of
// memory; `restart=foreground` makes the Controller refuse to restart. A restart takes the Controller away for two reads, then it reports a later start.
import type { HostActionEntry, MachineStatus } from '@orchardworks/agent-remote-protocol';
import { DirectoryError } from '../../src/kernel/directory-client.js';
import type { HostPairingService, RemoteHost } from '../../src/kernel/remote-host.js';
import { bundle, history as recorded, lowMemoryStatus, status as measured } from './maintenance-data.js';

export function installMaintenance(service: HostPairingService, hosts: RemoteHost[], params: URLSearchParams): void {
  // Without the parameter the Controller is an older one: the page has the methods but the Host does not declare the capability.
  const mac = hosts.find(candidate => candidate.id === 'mac')!;
  if (params.has('maintenance')) hosts.splice(hosts.indexOf(mac), 1, { ...mac, maintenance: true });
  let status: MachineStatus = params.get('memory') === 'low' ? lowMemoryStatus() : structuredClone(measured);
  let history: HostActionEntry[] = structuredClone(recorded.entries);
  let away = 0, startedAt = status.controller.startedAt;
  const note = (action: HostActionEntry['action'], outcome: HostActionEntry['outcome'], noted: HostActionEntry['note']) => { history = [{ id: `act-fixture-${history.length}`, action, at: Date.now(), outcome, note: noted }, ...history]; };
  Object.assign(service, {
    machineStatus: async (_hostId: string, options: { record?: boolean } = {}) => {
      if (away > 0) { away -= 1; throw new DirectoryError('The computer is away.', 'host_offline', 503); }
      if (options.record) note('status', 'completed', { code: 'status_read' });
      return { ...status, controller: { ...status.controller, startedAt } };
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
    diagnosticsBundle: async () => { note('diagnostics', 'completed', { code: 'diagnostics_built', bytes: bundle.bytes, shortened: bundle.shortened.length }); return bundle; },
    actionHistory: async () => ({ entries: history }),
  } satisfies Partial<HostPairingService>);
}
