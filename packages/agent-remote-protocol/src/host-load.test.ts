import { expect, it } from 'vitest';
import { hostLoad } from './host-load.js';

it('marks a Host overloaded, busy or idle by its free memory and CPU, and nothing without figures', () => {
  const figures = (free: number, cpu: number) => ({ memory: { used: 100 - free, total: 100 }, cpu: { usage: cpu } });
  expect([hostLoad(figures(9, 0.1)), hostLoad(figures(50, 0.86)), hostLoad(figures(20, 0.1)), hostLoad(figures(60, 0.7)), hostLoad(figures(62, 0.2))]).toEqual(['overloaded', 'overloaded', 'busy', 'busy', 'idle']);
  expect(hostLoad({})).toBeUndefined();
  expect(hostLoad({ cpu: { usage: 0.1 } })).toBe('idle');
});
