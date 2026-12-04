import { useCallback, useEffect, useRef, useState } from 'react';
import type { MachineStatus } from '@orchardworks/agent-remote-protocol';
import { useTranslate } from '@orchardworks/agent-client-web/react';
import type { HostPairingService, RemoteHost } from '../../kernel/remote-host.js';
import { maintenanceWords } from '../../kernel/maintenance-words.js';

type StatusService = Pick<HostPairingService, 'machineStatus'>;

/** The owner of an online computer whose Controller declared the maintenance actions is the only reader; an older Controller says to update. */
export const maintainsHost = (host: RemoteHost): boolean => host.online && host.maintenance === true && host.access !== 'shared';

/** How long after an answer the next read is asked for, and how long after a failure. */
export const WATCH_INTERVAL_MS = 2000;
export const WATCH_RETRY_MS = 6000;

export interface MachineStatusReading { status?: MachineStatus; error?: string; loading: boolean; /** Reads again now, after an action. */ reload(): void }

/**
 * The machine now, live while watched: the first read at once, then another `WATCH_INTERVAL_MS` after each answer, with the watch flag that keeps the Controller sampling.
 * Nothing is asked while the panel is not visible or the page is hidden (`visibilitychange`), a read is never doubled, and a failed read keeps the last figures and tries again later.
 */
export function useMachineStatus(host: RemoteHost, service: StatusService, visible: boolean): MachineStatusReading {
  const t = useTranslate();
  const [state, setState] = useState<{ status?: MachineStatus; error?: string }>({});
  const [loading, setLoading] = useState(false);
  const [shown, setShown] = useState(() => typeof document === 'undefined' || document.visibilityState !== 'hidden');
  const latest = useRef(service.machineStatus); latest.current = service.machineStatus;
  const reader = useRef<() => void>();
  const eligible = maintainsHost(host) && latest.current !== undefined;
  useEffect(() => {
    const change = () => setShown(document.visibilityState !== 'hidden');
    document.addEventListener('visibilitychange', change);
    return () => document.removeEventListener('visibilitychange', change);
  }, []);
  useEffect(() => {
    if (!visible || !eligible || !shown) { reader.current = undefined; return; }
    let stopped = false, busy = false, timer: ReturnType<typeof setTimeout> | undefined;
    const read = () => {
      if (stopped || busy || !latest.current) return;
      clearTimeout(timer); busy = true; setLoading(true);
      latest.current.call(service, host.id, { watch: true }).then(status => { if (!stopped) setState({ status }); timer = setTimeout(read, WATCH_INTERVAL_MS); },
        (error: unknown) => { if (!stopped) setState(previous => ({ ...previous, error: maintenanceWords(error, t, 'hosts.maintenance.readFailed') })); timer = setTimeout(read, WATCH_RETRY_MS); })
        .finally(() => { busy = false; if (!stopped) setLoading(false); });
    };
    reader.current = read;
    read();
    return () => { stopped = true; clearTimeout(timer); reader.current = undefined; };
  }, [visible, eligible, shown, host.id, service, t]);
  const reload = useCallback(() => reader.current?.(), []);
  return { ...state, loading, reload };
}
