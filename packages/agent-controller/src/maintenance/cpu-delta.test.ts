import { describe, expect, it } from 'vitest';
import { machineShare, parseCpuSeconds, shareOfMachine, treeSeconds } from './cpu-delta.js';

describe('processor time as ps prints it', () => {
  it.each([['0:00.02', 0.02], ['654:12.75', 39_252.75], ['1:02:03', 3723], ['2-03:04:05', 183_845], ['00:00:07', 7]])('reads %s as %s seconds', (text, seconds) => {
    expect(parseCpuSeconds(text)).toBeCloseTo(seconds as number, 5);
  });
  it('reads nothing from text that is not a time', () => { expect(parseCpuSeconds('abc')).toBeUndefined(); expect(parseCpuSeconds('')).toBeUndefined(); });
});

describe('the machine share between two readings', () => {
  it('is the busy part of the time that passed, over all cores', () => {
    expect(machineShare({ busy: 100, all: 400 }, { busy: 160, all: 600 })).toBeCloseTo(0.3);
  });
  it('is undefined when no time passed and never leaves 0 to 1', () => {
    expect(machineShare({ busy: 1, all: 10 }, { busy: 1, all: 10 })).toBeUndefined();
    expect(machineShare({ busy: 0, all: 0 }, { busy: 50, all: 10 })).toBe(1);
  });
});

describe('the seconds a tree used since the last reading', () => {
  const before = new Map([[1, 10], [2, 5]]);
  it('counts the increase of a process present in both, all of a new one, and nothing of one that ended', () => {
    expect(treeSeconds([{ pid: 1, seconds: 11.5 }, { pid: 2, seconds: 5 }, { pid: 3, seconds: 0.25 }], before)).toBeCloseTo(1.75);
  });
  it('counts nothing for a counter that went backwards, and for a process with no counter', () => {
    expect(treeSeconds([{ pid: 1, seconds: 2 }, { pid: 2 }], before)).toBe(0);
  });
  it('turns seconds over an interval into the share of the whole machine, at most 1', () => {
    expect(shareOfMachine(2, 2000, 10)).toBeCloseTo(0.1);
    expect(shareOfMachine(100, 1000, 4)).toBe(1);
    expect(shareOfMachine(1, 0, 4)).toBe(0);
  });
});
