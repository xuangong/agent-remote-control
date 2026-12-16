import { describe, expect, it } from 'vitest';
import { BUSY_STEP_MS, BUSY_TURN_MS, busyNoteText, mainSessionBusy, parseTaskInputs } from './index.js';

describe('a main session busy too long (operating model 2.5)', () => {
  const now = 100 * 60_000;
  it('is one step past 2 min or one turn past 10 min, and nothing while idle or within both', () => {
    expect(mainSessionBusy({ now })).toBeUndefined();
    expect(mainSessionBusy({ now, busySince: now - BUSY_TURN_MS + 1, stepSince: now - BUSY_STEP_MS + 1 })).toBeUndefined();
    expect(mainSessionBusy({ now, busySince: now - 3 * 60_000, stepSince: now - BUSY_STEP_MS })).toEqual({ turnMs: 3 * 60_000, stepMs: BUSY_STEP_MS, over: 'step' });
    expect(mainSessionBusy({ now, busySince: now - BUSY_TURN_MS, stepSince: now - 1000 })).toEqual({ turnMs: BUSY_TURN_MS, stepMs: 1000, over: 'turn' });
    // Without a step report, the turn's start is the step's.
    expect(mainSessionBusy({ now, busySince: now - BUSY_TURN_MS })).toMatchObject({ over: 'both' });
  });
  it('writes a note the bot and the page read back', () => {
    expect(parseTaskInputs(busyNoteText({ turnMs: 12 * 60_000 + 5, stepMs: 30_000, over: 'turn' }))).toEqual([{ kind: 'busy', turnMinutes: 12, stepMinutes: 0.5 }]);
  });
});
