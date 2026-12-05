import { describe, expect, it } from 'vitest';
import { chooseHost, loadOf, rankPlaces, type HostChoiceFilter } from './host-choice.js';
import type { HostPlace } from './host-places.js';

const mac = (free: number, cpu: number, sessions: number, extra: Partial<HostPlace> = {}): Omit<HostPlace, 'id' | 'name'> => ({ online: true, providers: ['claude'], cpu: { usage: cpu, cores: 8 }, memory: { used: 100 - free, total: 100 }, sessions, ...extra });
const place = (id: string, rest: Omit<HostPlace, 'id' | 'name'>): HostPlace => ({ id, name: id, ...rest });

describe('how loaded a Host is', () => {
  it('is overloaded under 10% free memory or over 85% CPU, busy under 25% free memory or over 60% CPU, otherwise idle', () => {
    expect(loadOf(place('a', mac(9, 0.1, 0)))).toBe('overloaded');
    expect(loadOf(place('a', mac(50, 0.86, 0)))).toBe('overloaded');
    expect(loadOf(place('a', mac(20, 0.1, 0)))).toBe('busy');
    expect(loadOf(place('a', mac(60, 0.7, 0)))).toBe('busy');
    expect(loadOf(place('a', mac(62, 0.2, 1)))).toBe('idle');
  });
  it('is unknown for a Host that reported no load, and for an offline one', () => {
    expect(loadOf(place('a', { online: true, providers: [] }))).toBeUndefined();
    expect(loadOf(place('a', mac(1, 1, 9, { online: false })))).toBeUndefined();
  });
});

describe('the order of Hosts by spare capacity', () => {
  it('puts more free memory first, then more idle CPU, then fewer sessions, and never an overloaded Host before another online one', () => {
    const ranked = rankPlaces([
      place('overloaded', mac(4, 0.1, 0)), place('less-memory', mac(40, 0.1, 0)), place('busy-cpu', mac(70, 0.5, 0)),
      place('more-sessions', mac(70, 0.2, 5)), place('fewest', mac(70, 0.2, 1)), place('offline', mac(90, 0, 0, { online: false })),
    ]);
    expect(ranked.map(item => item.id)).toEqual(['fewest', 'more-sessions', 'busy-cpu', 'less-memory', 'overloaded', 'offline']);
  });
  it('puts a Host with no load figures after the ones that have them, and before an overloaded one', () => {
    expect(rankPlaces([place('over', mac(5, 0.1, 0)), place('blind', { online: true, providers: [] }), place('ok', mac(50, 0.1, 0))]).map(item => item.id)).toEqual(['ok', 'blind', 'over']);
  });
});

describe('choosing a Host', () => {
  const os = (family: 'macos' | 'windows') => ({ os: { family, name: family === 'windows' ? 'Windows' : 'macOS', ...(family === 'windows' ? { version: '11' } : {}), arch: 'x64' } });
  const hosts = [place('mac-mini', mac(4, 0.9, 3, os('macos'))), place('office-windows', mac(62, 0.2, 1, { ...os('windows'), providers: ['claude', 'codex'] })), place('studio', mac(80, 0.1, 0, os('macos')))];
  it('takes the best match and says why', () => {
    expect(chooseHost(hosts, { os: 'windows' })).toEqual({ place: hosts[1], reason: 'chose office-windows: Windows 11, 62% memory free, 1 session' });
    expect(chooseHost(hosts, { os: 'macos' })).toMatchObject({ place: { id: 'studio' }, reason: 'chose studio: macOS, 80% memory free, 0 sessions' });
  });
  it('filters by provider as well', () => {
    expect(chooseHost(hosts, { provider: 'codex' } satisfies HostChoiceFilter)).toMatchObject({ place: { id: 'office-windows' } });
  });
  it('refuses when nothing matches, naming the requirement', () => {
    expect(() => chooseHost(hosts, { os: 'linux' })).toThrow('No online Host runs linux');
    expect(() => chooseHost(hosts, { os: 'windows', provider: 'pi' })).toThrow('No online Host runs windows with pi');
    expect(() => chooseHost([place('off', mac(50, 0, 0, { online: false }))], {})).toThrow('No online Host');
  });
  it('refuses when every match is overloaded, naming each one', () => {
    expect(() => chooseHost([hosts[0]!], { os: 'macos' })).toThrow('Every matching Host is overloaded: mac-mini (4% memory free, 90% CPU)');
  });
});

describe('choosing by trend and stability', () => {
  const windows = { os: { family: 'windows' as const, name: 'Windows', version: '11', arch: 'x64' } };
  const steady = (cpuAvg: number, drops1h = 0, drops24h = drops1h, direction: 'rising' | 'steady' | 'falling' = 'steady'): Partial<HostPlace> => ({
    trend15m: { minutes: 15, cpu: { min: cpuAvg, avg: cpuAvg, max: cpuAvg }, direction },
    stability: { drops1h: { total: drops1h, byReason: drops1h ? [{ reason: 'socket_closed', count: drops1h }] : [] }, drops24h: { total: drops24h, byReason: [] } } });
  it('explains the choice with its trend and its drops', () => {
    const hosts = [place('office-windows', mac(62, 0.12, 1, { ...windows, ...steady(0.12) }))];
    expect(chooseHost(hosts, {}).reason).toBe('chose office-windows: Windows 11, CPU avg 12% over 15 min, steady, 62% memory free, 1 session, no drops in 24 h');
  });
  it('says how many drops a Host had when it had some', () => {
    expect(chooseHost([place('a', mac(60, 0.1, 0, steady(0.1, 0, 2)))], {}).reason).toContain('2 drops in 24 h');
    expect(chooseHost([place('a', mac(60, 0.1, 0, steady(0.1, 1, 1)))], {}).reason).toContain('1 drop in the last hour');
  });
  it('prefers a steady or falling Host to a rising one even when the rising one has more room', () => {
    const hosts = [place('roomy-rising', mac(80, 0.1, 0, steady(0.1, 0, 0, 'rising'))), place('tight-steady', mac(40, 0.3, 2, steady(0.3))), place('falling', mac(30, 0.4, 3, steady(0.4, 0, 0, 'falling')))];
    expect(rankPlaces(hosts).map(item => item.id)).toEqual(['tight-steady', 'falling', 'roomy-rising']);
    expect(chooseHost(hosts, {}).place.id).toBe('tight-steady');
  });
  it('avoids a Host with three or more drops in the last hour, but takes it when nothing else fits', () => {
    const flapper = place('flapper', mac(90, 0.05, 0, steady(0.05, 3)));
    const others = [place('ok', mac(40, 0.3, 2, steady(0.3, 2))), place('over', mac(4, 0.1, 0, steady(0.1)))];
    expect(chooseHost([flapper, ...others], {}).place.id).toBe('ok');
    const forced = chooseHost([flapper, others[1]!], {});
    expect(forced.place.id).toBe('flapper');
    expect(forced.reason).toContain('dropped its connection 3 times in the last hour');
  });
  it('still refuses when every Host is overloaded, however steady', () => {
    expect(() => chooseHost([place('over', mac(4, 0.1, 0, steady(0.1)))], {})).toThrow(/overloaded/);
  });
  it('ranks a flapping Host after a rising one, since a drop costs more than a climb', () => {
    const hosts = [place('flapper', mac(90, 0.05, 0, steady(0.05, 4))), place('rising', mac(50, 0.2, 0, steady(0.2, 0, 0, 'rising')))];
    expect(rankPlaces(hosts).map(item => item.id)).toEqual(['rising', 'flapper']);
  });
});
