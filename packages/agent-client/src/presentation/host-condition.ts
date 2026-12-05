import type { Locale } from './messages.js';

/** What the page knows of a Host's connection: the Relay's `online`, and the time its Controller said it was uninstalled. */
export interface HostFacts { readonly online: boolean; readonly reconnecting?: true; readonly uninstalled?: true; readonly uninstalledAt?: number }
export type HostCondition =
  | { readonly state: 'online' }
  /** The Relay lost its connection a moment ago and expects it back within seconds: shown quietly, not as offline. */
  | { readonly state: 'reconnecting' }
  /** Not connected now; it comes back by itself. */
  | { readonly state: 'offline' }
  /** Its Controller was uninstalled: it does not come back until the person reinstalls it or removes the computer. */
  | { readonly state: 'uninstalled'; readonly uninstalledAt?: number };

/** The one rule for which of the four a Host is; nothing else reads `uninstalled` or `uninstalledAt`. */
export function hostCondition(host: HostFacts): HostCondition {
  if (host.uninstalled === true || host.uninstalledAt !== undefined) return { state: 'uninstalled', ...(host.uninstalledAt === undefined ? {} : { uninstalledAt: host.uninstalledAt }) };
  if (host.online) return { state: 'online' };
  return { state: host.reconnecting === true ? 'reconnecting' : 'offline' };
}

/** The day a Controller was uninstalled, in the page's language ("Nov 28, 2026", "2026年11月28日"). */
export function uninstalledDate(at: number, locale: Locale, timeZone?: string): string {
  return new Intl.DateTimeFormat(locale === 'zh' ? 'zh-CN' : 'en-US', { year: 'numeric', month: locale === 'zh' ? 'long' : 'short', day: 'numeric', ...(timeZone ? { timeZone } : {}) }).format(at);
}
