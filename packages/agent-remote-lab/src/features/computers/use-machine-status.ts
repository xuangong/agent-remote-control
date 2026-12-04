import { useCallback, useEffect, useRef, useState } from 'react';
import type { MachineStatus } from '@orchardworks/agent-remote-protocol';
import { useTranslate } from '@orchardworks/agent-client-web/react';
import type { HostPairingService, RemoteHost } from '../../kernel/remote-host.js';
import { maintenanceWords } from '../../kernel/maintenance-words.js';

type StatusService = Pick<HostPairingService, 'machineStatus'>;

/** The owner of an online computer whose Controller declared the maintenance actions is the only reader; an older Controller says to update. */
export const maintainsHost = (host: RemoteHost): boolean => host.online && host.maintenance === true && host.access !== 'shared';

export interface MachineStatusReading { status?: MachineStatus; error?: string; loading: boolean; /** Reads again as the person asked: the read is written to the Host's action history. */ refresh(): void; /** Reads again after an action, without recording a read. */ reload(): void }

/**
 * The machine now: read once when the page is visible, and again each time the person asks (which is also written to the Host's action history). A read in flight
 * is never doubled; a failed read keeps the last figures and says why.
 */
export function useMachineStatus(host: RemoteHost, service: StatusService, visible: boolean): MachineStatusReading {
  const t = useTranslate();
  const [state, setState] = useState<{ status?: MachineStatus; error?: string }>({});
  const [loading, setLoading] = useState(false);
  const busy = useRef(false), latest = useRef(service.machineStatus); latest.current = service.machineStatus;
  const eligible = maintainsHost(host) && latest.current !== undefined;
  const read = useCallback((record: boolean) => {
    if (busy.current || !latest.current) return;
    busy.current = true; setLoading(true);
    latest.current.call(service, host.id, record ? { record: true } : {}).then(status => setState({ status }),
      (error: unknown) => setState(previous => ({ ...previous, error: maintenanceWords(error, t, 'hosts.maintenance.readFailed') }))).finally(() => { busy.current = false; setLoading(false); });
  }, [host.id, service, t]);
  useEffect(() => { if (visible && eligible) read(false); }, [visible, eligible, host.id, read]);
  const refresh = useCallback(() => read(true), [read]);
  const reload = useCallback(() => read(false), [read]);
  return { ...state, loading, refresh, reload };
}
