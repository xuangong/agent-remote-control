import { isHostProviderSettings, isHostStatus, type HostProviderSettings, type HostStatus } from '@orchardworks/agent-remote-protocol';
import { conversationLocalStorage } from '../../kernel/conversation-storage.js';

/**
 * The last report of one computer, kept on this device so its page shows what the computer last said, instantly and while it is offline.
 *
 * Source. The Relay answers status reads live and keeps no last status (it keeps only the environment, which the page already reads from
 * the Host record), so the last status and the last provider settings are recorded here, per device, in the page-local store that
 * "clear cache on close" covers. A status carries its own sample time; provider settings are stamped with the time this device read them.
 * An older sample never replaces a newer one. Writes that fail leave the page working from what it has live.
 */
export interface HostReport {
  status?: HostStatus;
  providers?: { settings: HostProviderSettings; at: number };
}

const keyOf = (hostId: string) => `agent-remote-host-report:${hostId}`;

export function readHostReport(hostId: string): HostReport {
  let saved: unknown;
  try { saved = JSON.parse(conversationLocalStorage.getItem(keyOf(hostId)) ?? 'null'); } catch { return {}; }
  if (!saved || typeof saved !== 'object') return {};
  const { status, providers } = saved as { status?: unknown; providers?: { settings?: unknown; at?: unknown } };
  return {
    ...(isHostStatus(status) ? { status } : {}),
    ...(providers && isHostProviderSettings(providers.settings) && typeof providers.at === 'number' && Number.isFinite(providers.at) ? { providers: { settings: providers.settings, at: providers.at } } : {}),
  };
}

function write(hostId: string, report: HostReport): void {
  try { conversationLocalStorage.setItem(keyOf(hostId), JSON.stringify(report)); }
  catch { /* The page shows live readings; only the offline copy is lost. */ }
}

export function saveHostStatus(hostId: string, status: HostStatus): void {
  const report = readHostReport(hostId);
  if (report.status && report.status.sampledAt > status.sampledAt) return;
  write(hostId, { ...report, status });
}

export function saveHostProviders(hostId: string, settings: HostProviderSettings, at = Date.now()): void {
  write(hostId, { ...readHostReport(hostId), providers: { settings, at } });
}

export function clearHostReport(hostId: string): void { conversationLocalStorage.removeItem(keyOf(hostId)); }
