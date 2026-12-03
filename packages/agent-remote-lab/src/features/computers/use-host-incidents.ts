import { useEffect, useRef, useState } from 'react';
import type { SessionIncidentStats, SessionIncidentSummary } from '@orchardworks/agent-remote-protocol';
import { errorWords } from '@orchardworks/agent-client';
import { useTranslate } from '@orchardworks/agent-client-web/react';
import type { HostPairingService, RemoteHost } from '../../kernel/remote-host.js';

/** How often an open computer page reads the Host's recorded problems. */
const REFRESH_MS = 10_000;

/** The owner of an online computer whose Controller records incidents is the only reader; everyone else, and an older Controller, sees nothing. */
export const readsIncidents = (host: RemoteHost): boolean => host.online && host.incidents === true && host.access !== 'shared';

export interface IncidentReading<T> { value?: T; error?: string }
type IncidentService = Pick<HostPairingService, 'incidents' | 'incidentStats'>;

/** The Relay answers 501 for a Controller that records none: that is nothing to show, not a failure. */
const unsupported = (error: unknown): boolean => typeof error === 'object' && error !== null && (error as { status?: unknown }).status === 501;

/** Reads one figure of a Host while the page is visible; a failed read keeps the last value and says why, and an unsupported Host stops being asked. */
function useHostRead<T>(host: RemoteHost, visible: boolean, read: ((hostId: string) => Promise<T>) | undefined): IncidentReading<T> & { supported: boolean } {
  const t = useTranslate();
  const [reading, setReading] = useState<IncidentReading<T>>({});
  const [supported, setSupported] = useState(true);
  const latest = useRef(read); latest.current = read;
  const eligible = readsIncidents(host) && read !== undefined && supported;
  useEffect(() => {
    if (!visible || !eligible) return;
    let cancelled = false, reading = false;
    const refresh = () => {
      if (reading || document.visibilityState === 'hidden') return;
      reading = true;
      latest.current!(host.id).then(value => { if (!cancelled) setReading({ value }); },
        (error: unknown) => {
          if (cancelled) return;
          if (unsupported(error)) setSupported(false);
          else setReading(previous => ({ ...previous, error: errorWords(error, t, 'settings.computer.incidents.readFailed') }));
        }).finally(() => { reading = false; });
    };
    refresh();
    const timer = setInterval(refresh, REFRESH_MS);
    return () => { cancelled = true; clearInterval(timer); };
  }, [host.id, visible, eligible, t]);
  return { ...reading, supported };
}

/** The Host's recent problems, newest first. */
export function useIncidentList(host: RemoteHost, service: IncidentService, visible: boolean): IncidentReading<SessionIncidentSummary[]> & { supported: boolean } {
  const read = service.incidents?.bind(service);
  const result = useHostRead(host, visible, read ? async id => (await read(id)).incidents : undefined);
  return result;
}

/** The last day's opens as the Host counted them. */
export function useIncidentStats(host: RemoteHost, service: IncidentService, visible: boolean): IncidentReading<SessionIncidentStats> & { supported: boolean } {
  return useHostRead(host, visible, service.incidentStats?.bind(service));
}
