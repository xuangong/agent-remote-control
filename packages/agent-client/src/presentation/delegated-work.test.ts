import { describe, expect, it } from 'vitest';
import type { TaskView } from '@orchardworks/agent-remote-protocol';
import { delegatedWork, subSessionFacts } from './delegated-work.js';

const task = (state: TaskView['state']) => ({ state, title: `t-${state}`, updatedAt: 5 });

describe('delegated work', () => {
  it('reads a sub-session the way the subagent list reads a subagent', () => {
    expect(['working', 'queued', 'needs_input', 'idle', 'ended'].map(state => subSessionFacts(task(state as TaskView['state'])).state)).toEqual(['working', 'working', 'needs_you', 'idle', 'ended']);
    expect(subSessionFacts(task('idle'))).toEqual({ title: 't-idle', state: 'idle', activityAt: 5 });
  });
  it('counts the sub-sessions and subagents at work, nothing else', () => {
    expect(delegatedWork([task('working'), task('queued'), task('needs_input'), task('idle'), task('ended')],
      [{ title: 'a', status: 'running' }, { title: 'b', status: 'starting' }, { title: 'c', status: 'waiting' }, { title: 'd', status: 'closed' }, { title: 'e' }])).toEqual({ subSessions: 2, subagents: 2 });
    expect(delegatedWork([], [])).toEqual({ subSessions: 0, subagents: 0 });
  });
});
