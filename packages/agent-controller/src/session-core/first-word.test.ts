import { describe, expect, it } from 'vitest';
import { FirstWordClock } from './first-word.js';

describe('time to first word', () => {
  it('runs from the person\'s message to the first visible text after it', () => {
    const clock = new FirstWordClock();
    clock.personWrote(1_000);
    clock.wrote(4_200, 'Checking the logs.');
    clock.wrote(9_000, 'Found it.');
    expect(clock.take()).toBe(3_200);
  });

  it('ignores empty text, and counts from the earliest message not yet answered', () => {
    const clock = new FirstWordClock();
    clock.personWrote(1_000);
    clock.wrote(2_000, '  \n');
    clock.personWrote(3_000);
    clock.wrote(5_000, 'On it.');
    expect(clock.take()).toBe(4_000);
  });

  it('measures nothing without the person\'s message or without text, and starts over each turn', () => {
    const clock = new FirstWordClock();
    clock.wrote(2_000, 'Unprompted.');
    expect(clock.take()).toBeUndefined();
    clock.personWrote(3_000);
    expect(clock.take()).toBeUndefined();
    clock.wrote(4_000, 'Late.');
    expect(clock.take()).toBeUndefined();
  });

  it('keeps the first wait of a turn when the person writes again after the answer', () => {
    const clock = new FirstWordClock();
    clock.personWrote(0);
    clock.wrote(1_500, 'Yes.');
    clock.personWrote(2_000);
    clock.wrote(9_000, 'And that too.');
    expect(clock.take()).toBe(1_500);
  });
});
