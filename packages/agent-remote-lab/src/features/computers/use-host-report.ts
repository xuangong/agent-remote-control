import { useMemo } from 'react';
import type { HostStatus } from '@orchardworks/agent-remote-protocol';
import type { HostPairingService, RemoteHost } from '../../kernel/remote-host.js';
import { readHostReport } from './host-report.js';
import { useHostStatuses } from './use-host-statuses.js';

/** What a computer's page knows of its status: the live reading while it is online, the last one recorded on this device while it is not. */
export interface HostReportView {
  status?: HostStatus;
  /** The status could not be read this time; the last figures stay. */
  error?: string;
  /** The computer is offline: everything shown is what it last reported. */
  recorded: boolean;
  /** When it last reported, as far as this device knows: the newest of the recorded status and the recorded coding agents. */
  reportedAt?: number;
}

export function useHostReport(host: RemoteHost, service: Pick<HostPairingService, 'hostStatus'>, visible: boolean): HostReportView {
  const reading = useHostStatuses(service, [host], visible)[host.id];
  const recorded = !host.online;
  const live = reading?.status;
  return useMemo(() => {
    if (!recorded) return { ...(live ? { status: live } : {}), ...(reading?.error ? { error: reading.error } : {}), recorded };
    const kept = readHostReport(host.id);
    // A status read in this visit is newer than the stored one unless storage was full; take the newer either way.
    const status = live && (!kept.status || live.sampledAt >= kept.status.sampledAt) ? live : kept.status;
    const times = [status?.sampledAt, kept.providers?.at].filter((time): time is number => time !== undefined);
    return { ...(status ? { status } : {}), recorded, ...(times.length ? { reportedAt: Math.max(...times) } : {}) };
  }, [recorded, host.id, live, reading?.error]);
}
