import { useEffect, useRef, useState } from 'react';
import type { HostProviderChange, HostProviderSettings } from '@orchardworks/agent-remote-protocol';
import { errorWords } from '@orchardworks/agent-client';
import { useTranslate } from '@orchardworks/agent-client-web/react';
import type { HostPairingService, RemoteHost } from '../../kernel/remote-host.js';
import { readHostReport, saveHostProviders } from './host-report.js';

/** The providers of one computer as the page shows them: the live reading when there is one, otherwise the last one recorded on this device. */
export interface HostProvidersView {
  settings: HostProviderSettings | undefined;
  /** When these settings were read, in milliseconds since the epoch. */
  at: number | undefined;
  /** Read from the computer in this visit. Only live settings can be changed: a recorded revision is stale. */
  live: boolean;
  busy: boolean;
  error: string | undefined;
  request(input?: HostProviderChange): Promise<void>;
  /** Takes settings another call returned (a chosen executable). */
  replace(next: HostProviderSettings): void;
}

/**
 * Reads and changes the provider settings of one computer while its page is visible and it is online. Every settings value read is recorded
 * on this device (`host-report`), so an offline computer's page shows the last ones. One write at a time; after a write whose result is uncertain
 * the settings are read again and the write is never replayed.
 */
export function useHostProviders(host: RemoteHost, service: HostPairingService, visible: boolean): HostProvidersView {
  const t = useTranslate();
  const words = useRef(t); words.current = t;
  const [shown, setShown] = useState<{ settings: HostProviderSettings; at: number; live: boolean } | undefined>(() => {
    const kept = readHostReport(host.id).providers;
    return kept ? { ...kept, live: false } : undefined;
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const serial = useRef(0), writing = useRef(false), mounted = useRef(true);
  const serviceRef = useRef(service); serviceRef.current = service;
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; serial.current++; }; }, []);
  const take = (settings: HostProviderSettings) => { const at = Date.now(); saveHostProviders(host.id, settings, at); setShown({ settings, at, live: true }); };
  async function request(input?: HostProviderChange) {
    const read = serviceRef.current.providerSettings;
    if (!read || !host.online || writing.current) return;
    const ticket = ++serial.current;
    writing.current = true; setBusy(true); setError(undefined);
    try {
      const next = await read.call(serviceRef.current, host.id, input);
      if (mounted.current && ticket === serial.current) take(next);
    } catch (reason) {
      if (mounted.current && ticket === serial.current) {
        setError(errorWords(reason, words.current, 'hosts.providers.failed'));
        // Read state after an uncertain write; never replay the mutation.
        if (input && !('refresh' in input)) {
          setShown(current => current && { ...current, live: false });
          try { const next = await read.call(serviceRef.current, host.id); if (mounted.current && ticket === serial.current) take(next); } catch { /* The error above stays. */ }
        }
      }
    } finally { writing.current = false; if (mounted.current) setBusy(false); }
  }
  useEffect(() => { if (visible && host.online) void request(); }, [host.id, host.online, visible]);
  return { settings: shown?.settings, at: shown?.at, live: shown?.live ?? false, busy, error, request, replace: take };
}
