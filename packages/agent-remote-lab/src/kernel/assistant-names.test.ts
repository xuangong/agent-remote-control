import { expect, it } from 'vitest';
import { accountNames } from './assistant-names.js';

it('calls a subagent by its own title and never gives it an assistant name', () => {
  const names = accountNames([]);
  expect(names.session({ providerId: 'claude', nativeSessionId: 'kid', title: 'Review transport', parentNativeSessionId: 'lead' })).toBe('Review transport');
  expect(names.session({ providerId: 'claude', nativeSessionId: 'plain', title: 'Review transport' })).not.toBe('Review transport');
});

it('calls a work session of a bot by its own title and never gives it an assistant name', () => {
  const group = { window: { schemaVersion: 3, id: 'g', revision: 0, title: 'g', selectedPrimaryViewId: 'lead', selectedViewId: 'lead', views: [
    { id: 'lead', placement: 'primary', binding: { hostId: 'local', providerId: 'claude', nativeSessionId: 'lead', title: 'lead' } },
    { id: 'kid', placement: 'attached', attachedTo: 'lead', binding: { hostId: 'local', providerId: 'claude', nativeSessionId: 'builder', title: 'Build the board', subSessionOf: { hostId: 'local', providerId: 'claude', nativeSessionId: 'lead' } } }] },
    bots: { rank: 'm', members: {} } } as unknown as Parameters<typeof accountNames>[0][number];
  const names = accountNames([group]);
  expect(names.session({ providerId: 'claude', nativeSessionId: 'builder', title: 'Build the board' })).toBe('Build the board');
  expect(names.session({ hostId: 'local', providerId: 'claude', nativeSessionId: 'builder', title: 'anything' })).toBe('Build the board');
  expect(names.session({ providerId: 'claude', nativeSessionId: 'plain', title: 'Build the board' })).not.toBe('Build the board');
});
