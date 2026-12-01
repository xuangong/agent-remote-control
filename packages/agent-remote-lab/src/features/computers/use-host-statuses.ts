import { useEffect, useState } from 'react';
import type { HostStatus } from '@orchardworks/agent-remote-protocol';
import { errorWords } from '@orchardworks/agent-client';
import { useTranslate } from '@orchardworks/agent-client-web/react';
import type { HostPairingService, RemoteHost } from '../../kernel/remote-host.js';
import { saveHostStatus } from './host-report.js';

/** How often an open Hosts page reads each Host's status. */
const REFRESH_MS = 5_000;

export interface HostReading { status?: HostStatus; error?: string }
/** The last reading of each Host per service, kept while the page lives: Settings opens with the figures it last showed and refreshes them in place. */
const remembered = new WeakMap<object, Map<string, HostReading>>();
const lastReadings = (service: object) => { let map = remembered.get(service); if (!map) remembered.set(service, map = new Map()); return map; };

/** Reads the status of every online Host that offers it, while the page is visible; a failed read keeps the last figures. */
export function useHostStatuses(service: Pick<HostPairingService, 'hostStatus'>, hosts: readonly RemoteHost[], visible: boolean): Record<string, HostReading> {
  const t = useTranslate();
  const [readings, setReadings] = useState<Record<string, HostReading>>(() => Object.fromEntries(lastReadings(service)));
  const eligible = hosts.filter(host => host.online && host.hostStatus).map(host => host.id).join('\n');
  useEffect(() => {
    const read = service.hostStatus?.bind(service);
    if (!visible || !read || !eligible) return;
    let cancelled = false;
    const reading = new Set<string>();
    const update = (id: string, next: (previous: HostReading | undefined) => HostReading) => {
      if (cancelled) return;
      const value = next(lastReadings(service).get(id));
      lastReadings(service).set(id, value);
      if (value.status) saveHostStatus(id, value.status);
      setReadings(current => ({ ...current, [id]: value }));
    };
    const refresh = () => {
      if (document.visibilityState === 'hidden') return;
      for (const id of eligible.split('\n')) {
        if (reading.has(id)) continue;
        reading.add(id);
        read(id).then(status => update(id, () => ({ status })),
          (error: unknown) => update(id, previous => ({ ...previous, error: errorWords(error, t, 'hosts.statusUnavailable') })))
          .finally(() => reading.delete(id));
      }
    };
    refresh();
    const timer = setInterval(refresh, REFRESH_MS);
    return () => { cancelled = true; clearInterval(timer); };
  }, [service, eligible, visible, t]);
  return readings;
}
