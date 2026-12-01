/**
 * Which computer's page is open in Settings > Computers, and at which tab, as the address says it: `computer=<id>` and, off Overview,
 * `computerTab=<tab>`. The address is the one place this is kept, so a reload, a shared link and the history's Back and Forward all agree.
 * Pure: the page passes the address in and writes the one this returns.
 */
import { COMPUTER_TABS, type ComputerTab } from './destinations.js';

export interface ComputerPlace { readonly computer?: string; readonly tab: ComputerTab }

export const isComputerTab = (value: string | null | undefined): value is ComputerTab => COMPUTER_TABS.includes(value as ComputerTab);

export function computerPlaceOf(url: URL): ComputerPlace {
  const computer = url.searchParams.get('computer'), tab = url.searchParams.get('computerTab');
  return { ...(computer ? { computer } : {}), tab: isComputerTab(tab) ? tab : 'overview' };
}

/** The address of a place over the current one; no computer closes the page. Overview is the default tab and is not written. */
export function computerUrl(url: URL, place: { computer?: string | undefined; tab?: ComputerTab }): URL {
  const next = new URL(url);
  next.searchParams.delete('computer'); next.searchParams.delete('computerTab');
  if (!place.computer) return next;
  next.searchParams.set('computer', place.computer);
  if (place.tab && place.tab !== 'overview') next.searchParams.set('computerTab', place.tab);
  return next;
}
