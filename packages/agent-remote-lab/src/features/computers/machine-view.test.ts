import { describe, expect, it } from 'vitest';
import type { MachineStatus } from '@orchardworks/agent-remote-protocol';
import { chartPoints, linePath, remainderOf, remainderSeries, shownRows, stableOrder, viewRows, type ViewRow } from './machine-view.js';
import { maintenanceFixture } from './maintenance-fixtures.js';

const row = (key: string, cpu: number, rss = 1, kind: ViewRow['kind'] = 'program'): ViewRow => ({ key, kind, cpu, rss });
const status: MachineStatus = maintenanceFixture.status;

describe('the order of rows', () => {
  it('is the plain sort, largest first, the first time', () => {
    expect(stableOrder(undefined, [row('a', 0.1), row('b', 0.5), row('c', 0.3)], 'cpu')).toEqual(['b', 'c', 'a']);
    expect(stableOrder(undefined, [row('a', 1, 10), row('b', 1, 30)], 'memory')).toEqual(['b', 'a']);
  });
  it('keeps the order of the last sample while rows are close, so the list does not jump every tick', () => {
    const first = stableOrder(undefined, [row('a', 0.30), row('b', 0.28), row('c', 0.10)], 'cpu');
    expect(first).toEqual(['a', 'b', 'c']);
    // b is now above a, but not clearly (20% of 0.30 is 0.06): no swap.
    expect(stableOrder(first, [row('a', 0.30), row('b', 0.33), row('c', 0.10)], 'cpu')).toEqual(['a', 'b', 'c']);
    expect(stableOrder(first, [row('a', 0.30), row('b', 0.35), row('c', 0.10)], 'cpu')).toEqual(['a', 'b', 'c']);
  });
  it('reorders when a row is clearly ahead: by more than a fifth of the row above and by an absolute step', () => {
    const first = ['a', 'b', 'c'];
    expect(stableOrder(first, [row('a', 0.30), row('b', 0.40), row('c', 0.10)], 'cpu')).toEqual(['b', 'a', 'c']);
    // A tiny row never passes on a relative lead alone: 0.004 over 0.002 is 2x but under the absolute step.
    expect(stableOrder(['a', 'b'], [row('a', 0.002), row('b', 0.004)], 'cpu')).toEqual(['a', 'b']);
  });
  it('lets a clear leader rise as far as it is clearly ahead, and drops rows that are gone', () => {
    expect(stableOrder(['a', 'b', 'c'], [row('b', 0.2), row('c', 0.9), row('d', 0.1)], 'cpu')).toEqual(['c', 'b', 'd']);
  });
  it('uses a memory step of its own', () => {
    const MB = 2 ** 20;
    expect(stableOrder(['a', 'b'], [row('a', 0, 500 * MB), row('b', 0, 530 * MB)], 'memory')).toEqual(['a', 'b']);
    expect(stableOrder(['a', 'b'], [row('a', 0, 500 * MB), row('b', 0, 700 * MB)], 'memory')).toEqual(['b', 'a']);
  });
});

describe('what is shown, and what closes the sum', () => {
  it('lists the Controller, the sessions and the helpers always, and the other programs up to the limit, in the order', () => {
    const rows = [row('controller', 0.01, 1, 'controller'), row('p1', 0.02, 1, 'session'), row('h', 0.03, 1, 'helper'), ...Array.from({ length: 10 }, (_, index) => row(`a${index}`, 0.1 - index * 0.005))];
    const order = stableOrder(undefined, rows, 'cpu');
    const shown = shownRows(order, rows, 8);
    expect(shown.filter(item => item.kind === 'program')).toHaveLength(8);
    expect(shown.map(item => item.key)).toEqual(order.filter(key => !['a8', 'a9'].includes(key)));
  });
  it('closes the sum with a remainder: the status\'s own plus every program not shown, counted', () => {
    const shown = viewRows(status).filter(item => item.key !== 'a77b0e450');
    const remainder = remainderOf(status, shown);
    const hidden = status.programs.find(program => program.key === 'a77b0e450')!;
    expect(remainder).toEqual({ rss: status.others.rss + hidden.rss, cpu: status.others.cpu + hidden.cpu, count: status.morePrograms + 1 });
    const all = viewRows(status);
    const total = all.reduce((sum, item) => sum + item.rss, 0) + remainderOf(status, all).rss;
    expect(total).toBe(status.memory.used);
    expect(all.reduce((sum, item) => sum + item.cpu, 0) + remainderOf(status, all).cpu).toBeCloseTo(status.cpu.usage, 6);
  });
  it('sums the history of the programs not shown into the remainder\'s, keeping a gap a gap', () => {
    const history = { intervalMs: 2000, at: [1, 2, 3], cpu: [0.5, null, 0.5], memory: [1, null, 1], rows: { others: [0.1, null, 0.2], a77b0e450: [0.05, null, 0.05], a3f9c2d10: [0.3, 0.3, 0.3] } };
    const shown = viewRows(status).filter(item => item.key !== 'a77b0e450');
    expect(remainderSeries(history, status, shown)).toEqual([expect.closeTo(0.15), null, expect.closeTo(0.25)]);
  });
});

describe('the curve of a series', () => {
  const geometry = { width: 240, height: 64, perSecond: 2, origin: 1000 };
  it('places each point by its time and value, with the top at the maximum', () => {
    expect(chartPoints([1000, 3000], [0, 0.5], geometry, 1, 2000)).toEqual([[[0, 64], [4, 32]]]);
  });
  it('breaks the line at a gap and where intervals went missing, and never draws a zero for either', () => {
    const runs = chartPoints([0, 2000, 4000, 6000, 20_000], [0.1, null, 0.2, 0.3, 0.4], { ...geometry, origin: 0 }, 1, 2000);
    expect(runs.map(run => run.length)).toEqual([1, 2, 1]);
  });
  it('draws a single point as a short dash, so one sample is visible', () => {
    expect(linePath([[[10, 20]]])).toBe('M9.5 20L10 20');
    expect(linePath([[[0, 1], [2, 3]]])).toBe('M0 1L2 3');
  });
});

describe('the rows of a status that can end programs', () => {
  it('carries whether a program can be ended and whether that may cut the connection, and nothing for a row that does not say', () => {
    const rows = viewRows({ ...status, programs: [{ ...status.programs[0]!, endable: true, warns: 'connection' }, { ...status.programs[1]!, endable: false }, status.programs[2]!] });
    expect(rows.filter(item => item.kind !== 'session' && item.kind !== 'controller').map(item => [item.key, item.endable, item.warns])).toEqual([['a3f9c2d10', true, 'connection'], ['a77b0e450', false, undefined], ['a0c5d8e20', undefined, undefined]]);
  });
});
