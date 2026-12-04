/**
 * Picking a Host by what it runs and how much room it has.
 *
 * Contract: pure functions over `HostPlace`s as `list_hosts` reads them. `loadOf` marks an online Host with figures idle, busy or
 * overloaded (free memory under 10% or CPU over 85%); `rankPlaces` orders online Hosts by free memory share, then idle CPU, then
 * fewest running sessions, with Hosts that reported no load after those and overloaded ones after every other online Host, offline
 * Hosts last. `chooseHost` never returns an overloaded Host: it throws, saying what was asked for and why nothing fits.
 */
import { hostOsLabel, type HostOsFamily } from '@orchardworks/agent-remote-protocol';
import type { HostPlace } from './host-places.js';

export type HostLoad = 'idle' | 'busy' | 'overloaded';
export interface HostChoiceFilter { os?: HostOsFamily; provider?: string }

const OVERLOADED_FREE_MEMORY = 0.1, OVERLOADED_CPU = 0.85, BUSY_FREE_MEMORY = 0.25, BUSY_CPU = 0.6;
const freeMemory = (place: HostPlace) => place.memory && place.memory.total > 0 ? 1 - place.memory.used / place.memory.total : undefined;

export function loadOf(place: HostPlace): HostLoad | undefined {
  const free = freeMemory(place), cpu = place.cpu?.usage;
  if (!place.online || (free === undefined && cpu === undefined)) return undefined;
  if ((free !== undefined && free < OVERLOADED_FREE_MEMORY) || (cpu !== undefined && cpu > OVERLOADED_CPU)) return 'overloaded';
  if ((free !== undefined && free < BUSY_FREE_MEMORY) || (cpu !== undefined && cpu > BUSY_CPU)) return 'busy';
  return 'idle';
}

const tier = (place: HostPlace) => !place.online ? 3 : loadOf(place) === 'overloaded' ? 2 : loadOf(place) === undefined ? 1 : 0;

export function rankPlaces(places: readonly HostPlace[]): HostPlace[] {
  return [...places].sort((a, b) => tier(a) - tier(b)
    || (freeMemory(b) ?? 0) - (freeMemory(a) ?? 0) || (a.cpu?.usage ?? 0) - (b.cpu?.usage ?? 0) || (a.sessions ?? 0) - (b.sessions ?? 0));
}

const matches = (place: HostPlace, filter: HostChoiceFilter) => (filter.os === undefined || place.os?.family === filter.os) && (filter.provider === undefined || place.providers.includes(filter.provider));
const wanted = (filter: HostChoiceFilter) => [filter.os ? `runs ${filter.os}` : undefined, filter.provider ? `${filter.os ? 'with' : 'runs'} ${filter.provider}` : undefined].filter(Boolean).join(' ') || 'runs bots';

/** The Hosts that match, in the order `rankPlaces` gives. */
export function matchingPlaces(places: readonly HostPlace[], filter: HostChoiceFilter): HostPlace[] {
  return rankPlaces(places.filter(place => matches(place, filter)));
}

function why(place: HostPlace): string {
  const free = freeMemory(place);
  return [place.os ? hostOsLabel(place.os) : undefined, free === undefined ? undefined : `${Math.round(free * 100)}% memory free`,
    place.sessions === undefined ? undefined : `${place.sessions} session${place.sessions === 1 ? '' : 's'}`].filter(Boolean).join(', ');
}

export function chooseHost(places: readonly HostPlace[], filter: HostChoiceFilter): { place: HostPlace; reason: string } {
  const online = matchingPlaces(places, filter).filter(place => place.online);
  if (!online.length) throw new Error(`No online Host ${wanted(filter)}. list_hosts shows each Host, its system and its agents.`);
  const best = online[0]!;
  if (loadOf(best) === 'overloaded') {
    throw new Error(`Every matching Host is overloaded: ${online.map(place => `${place.name} (${[freeMemory(place) === undefined ? undefined : `${Math.round(freeMemory(place)! * 100)}% memory free`, place.cpu ? `${Math.round(place.cpu.usage * 100)}% CPU` : undefined].filter(Boolean).join(', ')})`).join('; ')}. Try again later or name a Host.`);
  }
  return { place: best, reason: `chose ${best.name}: ${why(best)}` };
}
