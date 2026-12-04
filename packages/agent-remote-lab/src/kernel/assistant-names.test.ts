import { expect, it } from 'vitest';
import { accountNames } from './assistant-names.js';

it('calls a subagent by its own title and never gives it an assistant name', () => {
  const names = accountNames([]);
  expect(names.session({ providerId: 'claude', nativeSessionId: 'kid', title: 'Review transport', parentNativeSessionId: 'lead' })).toBe('Review transport');
  expect(names.session({ providerId: 'claude', nativeSessionId: 'plain', title: 'Review transport' })).not.toBe('Review transport');
});
