/**
 * Picking a Host by what it runs and how much room it has.
 *
 * Contract: pure functions over `HostPlace`s as `list_hosts` reads them. `loadOf` marks an online Host with figures idle, busy or
 * overloaded (free memory under 10% or CPU over 85%); `rankPlaces` orders online Hosts by free memory share, then idle CPU, then
 * fewest running sessions, with Hosts that reported no load after those and overloaded ones after every other online Host, offline
 * Hosts last. Within a load tier a Host with `FLAPPING_DROPS` or more uplink drops in the last hour ranks after the others, and then one whose
 * 15 minute trend is rising after a steady or falling one: each of those only when nothing better fits. A Host that is `reconnecting` is not online: `chooseHost` never picks it and says so when it is the only match. `chooseHost` never returns an overloaded Host: it throws, saying what was asked for and why nothing fits.
 */
import { freeMemoryShare, hostLoad, hostOsLabel, type HostLoad, type HostOsFamily } from '@orchardworks/agent-remote-protocol';
import type { HostPlace } from './host-places.js';

export type { HostLoad };
export interface HostChoiceFilter { os?: HostOsFamily; provider?: string }

const freeMemory = (place: HostPlace) => freeMemoryShare(place);

export function loadOf(place: HostPlace): HostLoad | undefined {
  return place.online ? hostLoad(place) : undefined;
}

/** Drops in the last hour from which a Host counts as flapping. */
export const FLAPPING_DROPS = 3;
const flapping = (place: HostPlace) => (place.stability?.drops1h?.total ?? 0) >= FLAPPING_DROPS;
const rising = (place: HostPlace) => place.trend15m?.direction === 'rising';
const tier = (place: HostPlace) => !place.online ? 3 : loadOf(place) === 'overloaded' ? 2 : loadOf(place) === undefined ? 1 : 0;

export function rankPlaces(places: readonly HostPlace[]): HostPlace[] {
  return [...places].sort((a, b) => tier(a) - tier(b) || Number(flapping(a)) - Number(flapping(b)) || Number(rising(a)) - Number(rising(b))
    || (freeMemory(b) ?? 0) - (freeMemory(a) ?? 0) || (a.cpu?.usage ?? 0) - (b.cpu?.usage ?? 0) || (a.sessions ?? 0) - (b.sessions ?? 0));
}

const matches = (place: HostPlace, filter: HostChoiceFilter) => (filter.os === undefined || place.os?.family === filter.os) && (filter.provider === undefined || place.providers.includes(filter.provider));
const wanted = (filter: HostChoiceFilter) => [filter.os ? `runs ${filter.os}` : undefined, filter.provider ? `${filter.os ? 'with' : 'runs'} ${filter.provider}` : undefined].filter(Boolean).join(' ') || 'runs bots';

/** The Hosts that match, in the order `rankPlaces` gives. */
export function matchingPlaces(places: readonly HostPlace[], filter: HostChoiceFilter): HostPlace[] {
  return rankPlaces(places.filter(place => matches(place, filter)));
}

const drops = (place: HostPlace): string | undefined => {
  const hour = place.stability?.drops1h?.total, day = place.stability?.drops24h?.total;
  if (hour === undefined || day === undefined) return undefined;
  return hour > 0 ? `${hour} drop${hour === 1 ? '' : 's'} in the last hour` : day > 0 ? `${day} drop${day === 1 ? '' : 's'} in 24 h` : 'no drops in 24 h';
};

function why(place: HostPlace): string {
  const free = freeMemory(place), trend = place.trend15m, average = trend?.cpu?.avg;
  return [place.os ? hostOsLabel(place.os) : undefined,
    average === undefined ? undefined : `CPU avg ${Math.round(average * 100)}% over ${trend!.minutes} min`, trend?.direction,
    free === undefined ? undefined : `${Math.round(free * 100)}% memory free`,
    place.sessions === undefined ? undefined : `${place.sessions} session${place.sessions === 1 ? '' : 's'}`, drops(place)].filter(Boolean).join(', ');
}

export function chooseHost(places: readonly HostPlace[], filter: HostChoiceFilter): { place: HostPlace; reason: string } {
  const online = matchingPlaces(places, filter).filter(place => place.online);
  if (!online.length) {
    const returning = matchingPlaces(places, filter).filter(place => place.reconnecting);
    if (returning.length) throw new Error(`No online Host ${wanted(filter)}: ${returning.map(place => place.name).join(', ')} ${returning.length === 1 ? 'is' : 'are'} reconnecting. Try again in a moment.`);
    throw new Error(`No online Host ${wanted(filter)}. list_hosts shows each Host, its system and its agents.`);
  }
  const fit = online.filter(place => loadOf(place) !== 'overloaded'), best = fit[0] ?? online[0]!;
  if (!fit.length) {
    throw new Error(`Every matching Host is overloaded: ${online.map(place => `${place.name} (${[freeMemory(place) === undefined ? undefined : `${Math.round(freeMemory(place)! * 100)}% memory free`, place.cpu ? `${Math.round(place.cpu.usage * 100)}% CPU` : undefined].filter(Boolean).join(', ')})`).join('; ')}. Try again later or name a Host.`);
  }
  const caveat = flapping(best) ? ` (it dropped its connection ${best.stability!.drops1h!.total} times in the last hour; no steadier Host fits)` : rising(best) ? ' (load is rising; no steadier Host fits)' : '';
  return { place: best, reason: `chose ${best.name}: ${why(best)}${caveat}` };
}
