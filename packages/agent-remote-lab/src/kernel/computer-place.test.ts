import { expect, it } from 'vitest';
import { computerPlaceOf, computerUrl } from './computer-place.js';
import { destinationUrl } from './destinations.js';

const at = (path: string) => new URL(path, 'https://orchard.test');

it('reads the open computer and its tab from the address, and Overview when the tab is missing or unknown', () => {
  expect(computerPlaceOf(at('/?page=settings&group=computers&computer=h1&computerTab=agents'))).toEqual({ computer: 'h1', tab: 'agents' });
  expect(computerPlaceOf(at('/?page=settings&group=computers&computer=h1'))).toEqual({ computer: 'h1', tab: 'overview' });
  expect(computerPlaceOf(at('/?computer=h1&computerTab=nowhere'))).toEqual({ computer: 'h1', tab: 'overview' });
  expect(computerPlaceOf(at('/?page=settings&group=computers'))).toEqual({ tab: 'overview' });
});

it('writes a place over the address, keeps the other parameters, and writes no tab for Overview', () => {
  const base = at('/?page=settings&group=computers&mode=bot');
  expect(computerUrl(base, { computer: 'h1', tab: 'connections' }).search).toBe('?page=settings&group=computers&mode=bot&computer=h1&computerTab=connections');
  expect(computerUrl(at('/?computer=h1&computerTab=agents'), { computer: 'h1', tab: 'overview' }).search).toBe('?computer=h1');
  expect(computerUrl(at('/?mode=bot&computer=h1&computerTab=agents'), {}).search).toBe('?mode=bot');
});

it('keeps the open computer while Settings > Computers shows and drops it anywhere else', () => {
  const open = at('/?page=settings&group=computers&computer=h1&computerTab=agents');
  expect(destinationUrl(open, { destination: 'settings', group: 'computers' }).search).toContain('computer=h1&computerTab=agents');
  for (const target of [{ destination: 'settings' }, { destination: 'settings', group: 'general' }, { destination: 'chats' }, { destination: 'assistants' }] as const) {
    expect(destinationUrl(open, target).searchParams.has('computer')).toBe(false);
    expect(destinationUrl(open, target).searchParams.has('computerTab')).toBe(false);
  }
});

it('opens a named computer at a tab from another page', () => {
  const { searchParams } = destinationUrl(at('/?mode=bot'), { destination: 'settings', group: 'computers', computer: 'h2', computerTab: 'maintenance' });
  expect(Object.fromEntries(searchParams)).toEqual({ mode: 'bot', page: 'settings', group: 'computers', computer: 'h2', computerTab: 'maintenance' });
});
