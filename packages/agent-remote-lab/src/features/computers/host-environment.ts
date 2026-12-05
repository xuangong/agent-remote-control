import { hostOsLabel, hostOsOf } from '@orchardworks/agent-remote-protocol';
import { translator, type Translate } from '@orchardworks/agent-client';
import type { RemoteHost } from '../../kernel/remote-host.js';

export function hostEnvironmentLabels(host: RemoteHost, t: Translate = translator('en')): string[] {
  const value = host.environment;
  if (!value) return [];
  const os = hostOsOf(value);
  // A known system says its readable version and WSL in one mark ("Ubuntu (WSL)"); another one keeps its reported name.
  return [os ? hostOsLabel(os) : value.os.name, value.os.arch, ...(value.wsl && !os ? ['WSL'] : []), ...(value.container ? [t('hosts.env.container')] : []),
    ...(value.shell.name ? [value.shell.name] : []),
    ...value.browsers.filter(item => item.status === 'found').map(item => item.name),
    ...(value.vscode.status === 'found' ? ['VS Code'] : [])];
}
export function hostDisplayLabel(host: RemoteHost, t: Translate = translator('en'), label: string = host.name, load?: string): string {
  return [label, host.online ? t('common.online') : host.reconnecting ? t('settings.computer.reconnecting') : t('common.offline'), ...(load ? [load] : []), ...(host.access === 'shared' ? [t('hosts.env.shared')] : []),
    ...(host.environment ? hostEnvironmentLabels(host, t) : [t('hosts.env.unknown')])].join(' · ');
}

export function matchesHostEnvironment(host: RemoteHost, query: string): boolean {
  const value = host.environment;
  const terms = [host.name, host.online ? 'online' : 'offline', ...hostEnvironmentLabels(host),
    ...(host.providers ?? []).flatMap(item => [item.providerId, item.displayName]), host.providerId ?? '',
    value?.os.platform === 'darwin' ? 'mac macos' : value?.os.platform === 'win32' ? 'windows win' : value?.os.platform ?? '',
    ...(value?.shells ?? []).filter(item => item.status === 'found').map(item => item.name),
    value?.vscode.status === 'found' ? 'vscode' : ''].join(' ').toLowerCase();
  return query.toLowerCase().trim().split(/\s+/).every(term => terms.includes(term));
}
