import { expect, it } from 'vitest';
import { smokeProviders } from './providers.js';

it('keeps two independent weak-network runs, every full condition and only Codex on all native paths', () => {
  const plan = smokeProviders([]);
  expect(plan.profile).toBe('codex');
  expect(plan.primary).toBe('codex');
  expect(plan.writers).toEqual(['codex']);
  expect(Array.from({ length: 20 }, (_, index) => plan.restart(index))).toEqual(Array(20).fill('codex'));
  expect(plan.network(true)).toEqual([true, false].map(independent => ({ provider: 'codex', rttMs: 300, lossRate: 0.02, independent })));
  expect(plan.network(false)).toEqual([
    ...[50, 300, 1500].flatMap(rttMs => [0.02, 0.1].map(lossRate => ({ provider: 'codex', independent: true, rttMs, lossRate }))),
    plan.network(true)[1],
  ]);
  expect(() => smokeProviders(['--condition', 'claude:300:0.02']).network(true)).toThrow(/smoke:claude/);
});

it('retains mixed coverage only on explicit request', () => {
  const plan = smokeProviders(['--with-claude']);
  expect(plan.primary).toBe('claude');
  expect(plan.writers).toEqual(['codex', 'claude']);
  expect([plan.restart(0), plan.restart(1)]).toEqual(['claude', 'codex']);
  expect(plan.network(true).map(item => item.provider)).toEqual(['claude', 'codex']);
  expect(plan.network(false).map(item => item.provider)).toEqual([...Array(6).fill('claude'), 'codex']);
});
