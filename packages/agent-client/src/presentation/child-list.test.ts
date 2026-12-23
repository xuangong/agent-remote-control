import { describe, expect, it } from 'vitest';
import { CHILD_RECENT_MS, searchChildList, splitChildList, type ChildListFacts } from './child-list.js';

const now = Date.parse('2026-12-06T10:00:00.000Z'), minute = 60_000;
const child = (title: string, state: ChildListFacts['state'], ago?: number): ChildListFacts => ({ title, state, ...(ago === undefined ? {} : { activityAt: now - ago }) });
const titles = (items: readonly ChildListFacts[]) => items.map(item => item.title);

describe('splitChildList', () => {
  const items = [
    child('old ended', 'ended', 3 * 60 * minute),
    child('working long', 'working', 50 * minute),
    child('just ended', 'ended', 2 * minute),
    child('needs you', 'needs_you', 10 * minute),
    child('ended at the edge', 'ended', CHILD_RECENT_MS),
    child('idle lately', 'idle', 5 * minute),
    child('never said', 'ended'),
    child('working now', 'working', 0),
  ];
  it('shows children that need you, work or ended within half an hour, the most recent activity first', () => {
    const split = splitChildList(items, item => item, now);
    expect(titles(split.shown)).toEqual(['working now', 'just ended', 'idle lately', 'needs you', 'working long']);
    expect(split.counts).toEqual({ verifyingUsage: 0, needsYou: 1, working: 2, recent: 2 });
  });
  it('puts older ended children and those with no known activity behind Earlier, the most recent first', () => {
    expect(titles(splitChildList(items, item => item, now).earlier)).toEqual(['ended at the edge', 'old ended', 'never said']);
  });
  it('keeps the child on screen shown, whatever its age', () => {
    const split = splitChildList(items, item => item, now, item => item.title === 'old ended');
    expect(titles(split.shown)).toContain('old ended');
    expect(titles(split.earlier)).toEqual(['ended at the edge', 'never said']);
  });
  it('keeps the given order among children with the same activity time', () => {
    expect(titles(splitChildList([child('b', 'working', 0), child('a', 'working', 0)], item => item, now).shown)).toEqual(['b', 'a']);
  });
});

describe('searchChildList', () => {
  const items = [child('Fix the Sidebar nest', 'ended'), child('修复子助手列表', 'ended'), child('Review release', 'ended')];
  it('matches every word of the query in the title, case and width aside', () => {
    expect(titles(searchChildList(items, item => item.title, 'sidebar FIX'))).toEqual(['Fix the Sidebar nest']);
    expect(titles(searchChildList(items, item => item.title, '子助手'))).toEqual(['修复子助手列表']);
    expect(titles(searchChildList(items, item => item.title, 'ｒｅｖｉｅｗ'))).toEqual(['Review release']);
    expect(searchChildList(items, item => item.title, '  ')).toHaveLength(3);
  });
});
