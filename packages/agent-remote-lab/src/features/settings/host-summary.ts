import type { Translate } from '@orchardworks/agent-client';
import { translator } from '@orchardworks/agent-client';

/** No computer is online and every one that is not uninstalled lost its connection a moment ago. */
const reconnectingOnly = (hosts: readonly { reconnecting?: true; uninstalled?: true }[]) => hosts.some(host => host.reconnecting) && hosts.every(host => host.reconnecting || host.uninstalled);

/** The state of the computers as one dot: none paired, all online, some online, all reconnecting, or none online. */
export function hostsState(hosts: readonly { online: boolean; reconnecting?: true; uninstalled?: true }[]): 'none' | 'online' | 'partial' | 'reconnecting' | 'offline' {
  const online = hosts.filter(host => host.online).length;
  return !hosts.length ? 'none' : online === hosts.length ? 'online' : online ? 'partial' : reconnectingOnly(hosts) ? 'reconnecting' : 'offline';
}

/** "2 computers online", "1 of 2 online", "All computers offline": the lead of Settings > Computers and its row on the phone. */
export function hostSummary(hosts: readonly { online: boolean; reconnecting?: true; uninstalled?: true }[], loaded: boolean, t: Translate = translator('en')): string {
  if (!hosts.length) return loaded ? t('settings.computers.none') : t('settings.computers.checking');
  const online = hosts.filter(host => host.online).length;
  if (!online && reconnectingOnly(hosts)) return t('settings.computers.reconnecting');
  if (!online) return hosts.every(host => host.uninstalled) ? t('settings.computers.allUninstalled') : t('settings.computers.allOffline');
  return online === hosts.length ? t('settings.computers.online', { count: online }) : t('settings.computers.someOnline', { online, total: hosts.length });
}
