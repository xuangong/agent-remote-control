import { describe, expect, it } from 'vitest';
import { createSyncTrace } from './sync-trace.js';

describe('createSyncTrace', () => {
  it('records an episode stage by stage, with when each stage began and how long it lasted, and tells its listeners of each change', () => {
    const trace = createSyncTrace();
    let told = 0; trace.subscribe(() => { told++; });
    trace.observe('a', { syncing: true, stage: 'connection' }, 1_000);
    trace.observe('a', { syncing: true, stage: 'connection' }, 1_500);
    trace.observe('a', { syncing: true, stage: 'host' }, 2_000);
    expect(trace.episodes('a')).toEqual([{ startedAt: 1_000, steps: [{ stage: 'connection', at: 1_000, ms: 1_000 }, { stage: 'host', at: 2_000 }] }]);
    trace.observe('a', { syncing: true, stage: 'first_page' }, 4_500);
    trace.observe('a', { syncing: false, stage: 'first_page' }, 5_200);
    expect(trace.episodes('a')).toEqual([{ startedAt: 1_000, endedAt: 5_200,
      steps: [{ stage: 'connection', at: 1_000, ms: 1_000 }, { stage: 'host', at: 2_000, ms: 2_500 }, { stage: 'first_page', at: 4_500, ms: 700 }] }]);
    expect(told).toBe(4);
    expect(trace.revision()).toBe(4);
    // Not syncing with no episode open changes nothing and tells no one.
    trace.observe('a', { syncing: false, stage: 'first_page' }, 6_000);
    expect(told).toBe(4);
    expect(trace.revision()).toBe(4);
  });
  it('lists the episodes newest first, keeps the last ten of a conversation and the last fifty conversations', () => {
    const trace = createSyncTrace();
    for (let index = 0; index < 12; index++) {
      trace.observe('a', { syncing: true, stage: 'attach' }, index * 100);
      trace.observe('a', { syncing: false, stage: 'attach' }, index * 100 + 10);
    }
    expect(trace.episodes('a').map(episode => episode.startedAt)).toEqual([1100, 1000, 900, 800, 700, 600, 500, 400, 300, 200]);
    for (let index = 0; index < 50; index++) trace.observe(`other-${index}`, { syncing: true, stage: 'attach' }, 5_000);
    expect(trace.episodes('a')).toEqual([]);
    expect(trace.episodes('other-0')).toHaveLength(1);
  });
  it('gives copies: a reader cannot change what it keeps', () => {
    const trace = createSyncTrace();
    trace.observe('a', { syncing: true, stage: 'attach' }, 0);
    trace.episodes('a')[0]!.steps[0]!.stage = 'host';
    expect(trace.episodes('a')[0]!.steps[0]!.stage).toBe('attach');
  });
});
