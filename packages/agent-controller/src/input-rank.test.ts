import { describe, expect, it } from 'vitest';
import { inputRank } from './team.js';

// The order a session reads what waits on it: the person, urgent messages, task updates, then normal messages and rooms.
describe('the order of waiting input', () => {
  it('puts what the person wrote first, an urgent message next, then a sub-session result, then a normal message or a room', () => {
    const inputs = [
      { name: 'normal', text: '[Message from Tracker · m000000000001]', priority: 'normal' as const },
      { name: 'room', text: '[Room "Plan" · r1 · 2 new]' },
      { name: 'result', text: '[Sub-session s_1 · result]' },
      { name: 'urgent', text: '[Message from Tracker · m000000000002 · urgent]', priority: 'urgent' as const },
      { name: 'person', text: '[The person wrote to Chief]' },
      { name: 'older message', text: '[Message from Scribe · m000000000003]' },
    ];
    expect([...inputs].sort((a, b) => inputRank(a) - inputRank(b)).map(input => input.name)).toEqual(['person', 'urgent', 'result', 'normal', 'room', 'older message']);
  });
  it('keeps the standing instructions and the work log one frame ahead of an urgent message, as they are read with it (E15 on 2026-12-09)', () => {
    const inputs = [
      { name: 'urgent', text: '[Message from Chief · m000000000002 · urgent]', priority: 'urgent' as const },
      { name: 'work log', text: '[Work log since your last turn · 1 new]' },
      { name: 'standing', text: '[Your standing instructions · v23 · update]' },
      { name: 'person', text: '[The person wrote to Chief]' },
    ];
    expect([...inputs].sort((a, b) => inputRank(a) - inputRank(b)).map(input => input.name)).toEqual(['person', 'work log', 'standing', 'urgent']);
  });
});
