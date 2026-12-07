// @vitest-environment jsdom
import { act } from 'react';
import { describe, expect, it } from 'vitest';
import type { AgentChildSession, ProjectedTimelineEntry, TaskView } from '@orchardworks/agent-remote-protocol';
import { TaskDirectoryContext, type TaskDirectory } from './TaskDirectory.js';
import { LocaleContext } from './locale.js';
import { render, rerender } from '../test/setup.js';
import { AgentTimeline } from './AgentTimeline.js';
import { createReplicaState, type AgentReplicaState } from '@orchardworks/agent-client';

const child = (nativeSessionId: string, parentTurnId?: string): AgentChildSession => ({
  nativeSessionId, title: `Review ${nativeSessionId}`, role: 'Reviewer', description: 'Check the native flow',
  createdAt: '2026-09-10T00:00:00Z', parentTurnId, status: 'running', observation: 'live',
});
const entry = (seq: number, turnId: string, text: string): ProjectedTimelineEntry => ({
  providerId: 'codex', turnId, item: { type: 'assistant_message', text, messageId: `message-${seq}` },
  timestamp: '2026-09-10T00:00:00Z', seqStart: seq, seqEnd: seq,
  sourceSeqRanges: [{ startSeq: seq, endSeq: seq }], collapsed: [], resources: [],
});
function state(children: AgentChildSession[], entries: ProjectedTimelineEntry[]): AgentReplicaState {
  return {
    ...createReplicaState(),
    agent: {
      id: 'parent', providerId: 'codex', createdAt: '2026-09-10T00:00:00Z', updatedAt: '2026-09-10T00:00:00Z',
      status: 'running', activeTurn: null, pendingInteractions: [],
      capabilities: { history: true, sendMessage: true, steer: false, cancel: true, readResource: true, interactions: { question: true, toolApproval: true, planApproval: true } },
      runtimeInfo: { providerId: 'codex', sessionId: 'native-parent', status: 'running', childSessions: children },
    },
    timeline: { epoch: 'epoch', initialized: true, entries, nextSeq: 10, hasOlder: false, pendingLive: [] },
  };
}

describe('AgentTimeline child sessions', () => {
  it('keeps collapsible child navigation available in content-only views', async () => {
    const opened: string[] = [];
    const container = await render(<AgentTimeline
      state={state([child('review')], [entry(1, 'turn', 'Review requested')])}
      onOpenChildSession={item => { opened.push(item.nativeSessionId); }}
    />);
    const details = container.querySelector<HTMLDetailsElement>('details[aria-label="Session subagents"]');
    expect(details).not.toBeNull();
    expect(container.querySelector('.agent-timeline-entries')!.nextElementSibling).toBe(details);
    expect(details!.open).toBe(false);
    await act(async () => details!.querySelector('summary')!.click());
    await act(async () => details!.querySelector<HTMLButtonElement>('[data-child-session-id="review"]')!.click());
    expect(opened).toEqual(['review']);
  });

  it('keeps children from every turn in one collapsible tail list and opens the selected native chat', async () => {
    const selected: string[] = [];
    const entries = [entry(1, 'turn-one', 'Starting review'), entry(2, 'turn-one', 'Review underway'), entry(3, 'turn-two', 'Other reply')];
    const children = [child('one', 'turn-one'), child('two', 'turn-two'), child('unassociated')];
    const container = await render(<AgentTimeline state={state(children, entries)} onOpenChildSession={(item) => { selected.push(item.nativeSessionId); }} />);
    const rows = container.querySelectorAll<HTMLButtonElement>('[data-child-session-id]');
    expect(rows).toHaveLength(3);
    expect(container.querySelectorAll('.agent-child-sessions')).toHaveLength(1);
    expect(container.querySelector('.agent-timeline-entries [data-child-session-id]')).toBeNull();
    const details = container.querySelector<HTMLDetailsElement>('details[aria-label="Session subagents"]')!;
    expect(container.querySelector('.agent-timeline-entries')!.nextElementSibling).toBe(details);
    expect(details.open).toBe(false);
    expect([...rows].every(row => row.closest('details') === details)).toBe(true);
    expect(rows[0]!.textContent).toContain('Reviewer');
    await act(async () => details.querySelector('summary')!.click());
    expect(details.open).toBe(true);
    await act(async () => rows[0]!.click());
    expect(selected).toEqual(['one']);
    await rerender(container, <AgentTimeline state={state(children, [...entries, entry(4, 'turn-one', 'Review finished')])} />);
    expect(container.querySelectorAll('[data-child-session-id]')).toHaveLength(3);
    expect(container.querySelector('details')).toBe(details);
    expect(details.open).toBe(true);
    expect(container.querySelector('.agent-timeline-entries [data-child-session-id]')).toBeNull();
    await act(async () => details.querySelector('summary')!.click());
    expect(details.open).toBe(false);
  });

  it('starts session subagents collapsed, preserves expansion during updates, and resets for another session', async () => {
    const selected: string[] = [];
    const initial = state([child('one')], []);
    const onOpen = (item: Pick<AgentChildSession, 'nativeSessionId'>) => { selected.push(item.nativeSessionId); };
    const container = await render(<AgentTimeline state={initial} onOpenChildSession={onOpen} />);
    const details = container.querySelector<HTMLDetailsElement>('details[aria-label="Session subagents"]');
    expect(details).not.toBeNull();
    expect(details!.open).toBe(false);
    expect(details!.querySelector('summary')?.textContent).toBe('Session subagents 1 working');
    await act(async () => details!.querySelector('summary')!.click());
    expect(details!.open).toBe(true);
    await act(async () => details!.querySelector<HTMLButtonElement>('[data-child-session-id]')!.click());
    expect(selected).toEqual(['one']);
    await rerender(container, <AgentTimeline state={state([{ ...child('one'), status: 'idle' }], [])} onOpenChildSession={onOpen} />);
    expect(container.querySelector<HTMLDetailsElement>('details')!.open).toBe(true);
    await rerender(container, <AgentTimeline state={{ ...initial, agent: { ...initial.agent!, id: 'another-parent' } }} />);
    expect(container.querySelector<HTMLDetailsElement>('details')!.open).toBe(false);
  });

  it('orders children by their latest activity, keeping it as statuses change regardless of origin availability', async () => {
    const first = child('first', 'unloaded');
    const second = { ...child('second'), createdAt: '2026-09-10T00:00:01Z' };
    const container = await render(<AgentTimeline state={state([second, first], [entry(1, 'other', 'Unrelated reply')])} />);
    expect(container.querySelector('[data-entry-key] [data-child-session-id]')).toBeNull();
    expect([...container.querySelectorAll('[data-child-session-id]')].map((row) => row.getAttribute('data-child-session-id'))).toEqual(['second', 'first']);
    await rerender(container, <AgentTimeline state={state([{ ...second, status: 'waiting' }, first], [entry(1, 'other', 'Unrelated reply')])} />);
    expect([...container.querySelectorAll('[data-child-session-id]')].map((row) => row.getAttribute('data-child-session-id'))).toEqual(['second', 'first']);
    expect(container.querySelector('[aria-label="Session subagents"]')?.textContent).toContain('Waiting for response');
  });
  it('keeps children with a recorded creation call at the tail as their status changes', async () => {
    const spawned = { ...child('review'), parentCallId: 'spawn-review' };
    const spawn = { ...entry(2, 'creation-turn', ''), item: { type: 'tool_call' as const, callId: 'spawn-review', name: 'spawn_agent', status: 'completed' as const, error: null, detail: { type: 'other' as const, description: 'Native collaboration' } } };
    const send = { ...entry(4, 'later-turn', ''), item: { type: 'tool_call' as const, callId: 'send-review', name: 'send_input', status: 'completed' as const, error: null, detail: { type: 'other' as const, description: 'Native collaboration' } } };
    const entries = [entry(1, 'creation-turn', 'Delegating review'), spawn, entry(3, 'later-turn', 'Checking progress'), send];
    const container = await render(<AgentTimeline state={state([spawned], entries)} />);
    expect(container.querySelector('[data-entry-key] [data-child-session-id]')).toBeNull();
    expect(container.querySelector('details [data-child-session-id]')?.textContent).toContain('Review review');
    await rerender(container, <AgentTimeline state={state([{ ...spawned, status: 'waiting' }], entries)} />);
    expect(container.querySelectorAll('.agent-child-sessions')).toHaveLength(1);
    expect(container.querySelector('[data-entry-key] [data-child-session-id]')).toBeNull();
    expect(container.querySelector('details [data-child-session-id]')?.textContent).toContain('Waiting for response');
  });

  it('keeps the same tail list and its expansion when older origin history arrives', async () => {
    const children = [child('first', 'old-turn'), child('second', 'old-turn')];
    const container = await render(<AgentTimeline state={state(children, [entry(3, 'new-turn', 'New reply')])} />);
    const details = container.querySelector<HTMLDetailsElement>('details[aria-label="Session subagents"]')!;
    await act(async () => details.querySelector('summary')!.click());
    await rerender(container, <AgentTimeline state={state([...children].reverse(), [entry(1, 'old-turn', 'Original reply'), entry(3, 'new-turn', 'New reply')])} />);
    expect(container.querySelector('details')).toBe(details);
    expect(details.open).toBe(true);
    expect([...container.querySelectorAll('[data-child-session-id]')].map((row) => row.getAttribute('data-child-session-id'))).toEqual(['first', 'second']);
    expect(container.querySelector('[data-entry-key] [data-child-session-id]')).toBeNull();
  });

  it('opens a closed child with saved history and labels the observation honestly', async () => {
    const opened: string[] = [];
    const saved = { ...child('saved'), status: 'closed' as const, observation: 'saved_history' as const, updatedAt: new Date().toISOString() };
    const container = await render(<AgentTimeline state={state([saved], [])} onOpenChildSession={(item) => { opened.push(item.nativeSessionId); }} />);
    const button = container.querySelector<HTMLButtonElement>('[data-child-session-id]')!;
    expect(button.disabled).toBe(false);
    expect(button.textContent).toContain('Closed');
    expect(button.textContent).toContain('Saved history');
    await act(async () => button.click());
    expect(opened).toEqual(['saved']);
  });

});

it('reports working children while collapsed and clears the indicator when they stop', async () => {
  const children = [child('working'), { ...child('ready'), status: 'idle' as const }, { ...child('question'), status: 'waiting' as const }];
  const container = await render(<AgentTimeline state={state(children, [])} />);
  const details = container.querySelector<HTMLDetailsElement>('details')!;
  expect(details.open).toBe(false);
  expect(details.querySelector('summary')?.textContent).toContain('1 working');
  await act(async () => details.querySelector('summary')!.click());
  expect(details.querySelector('[data-child-session-id="working"]')?.textContent).toContain('Working');
  await rerender(container, <AgentTimeline state={state(children.map(item => ({ ...item, status: 'idle' })), [])} />);
  expect(details.querySelector('.agent-child-working-count')).toBeNull();
  expect(details.querySelector('summary')?.textContent).toContain('None working now');
  expect(details.open).toBe(true);
});

it('retains known children when the active snapshot has no direct child metadata', async () => {
  const container = await render(<AgentTimeline state={state([], [])} childrenFor={id => id === 'native-parent' ? [child('known')] : []} />);
  expect(container.querySelector('[data-child-session-id="known"]')?.textContent).toContain('Review known');
  expect(container.querySelector('summary')?.textContent).toContain('1 working');
});

it('merges directory and runtime children once while retaining the live status', async () => {
  const container = await render(<AgentTimeline
    state={state([child('shared', 'turn-one')], [entry(1, 'turn-one', 'Working on review')])}
    childrenFor={id => id === 'native-parent' ? [{ ...child('shared'), status: 'closed' }, child('recorded')] : []} />);
  const details = container.querySelector<HTMLDetailsElement>('details[aria-label="Session subagents"]')!;
  expect(container.querySelectorAll('.agent-child-sessions')).toHaveLength(1);
  expect(details.querySelectorAll('[data-child-session-id]')).toHaveLength(2);
  expect(details.querySelectorAll('[data-child-session-id="shared"]')).toHaveLength(1);
  expect(details.querySelector('[data-child-session-id="shared"]')?.textContent).toContain('Working');
  expect(details.querySelector('summary')?.textContent).toContain('2 working');
});

describe('the fold of a bot session: its sub-sessions and its subagents', () => {
  const task = (taskId: string, ownerSession: string): TaskView => ({ taskId, title: `Task ${taskId}`, state: 'working', worker: { hostId: 'mac', providerId: 'codex' },
    owner: { hostId: 'mac', providerId: 'codex', nativeSessionId: ownerSession }, createdAt: Date.now(), updatedAt: Date.now() });
  const directory = (opened: string[]) => ({ canOpen: () => true, open: (taskId: string) => { opened.push(taskId); }, act: async () => {},
    owned: (owner: { providerId: string; nativeSessionId: string }) => [task('mine', 'native-parent'), task('theirs', 'other')].filter(item => item.owner.nativeSessionId === owner.nativeSessionId && item.owner.providerId === owner.providerId) }) as TaskDirectory;

  it('lists the session\'s own sub-sessions from the directory beside its subagents, under one title, and opens a sub-session\'s conversation', async () => {
    const opened: string[] = [];
    const container = await render(<TaskDirectoryContext.Provider value={directory(opened)}>
      <AgentTimeline state={state([child('review')], [entry(1, 'turn', 'Delegated')])} onOpenChildSession={() => {}} /></TaskDirectoryContext.Provider>);
    const details = container.querySelector<HTMLDetailsElement>('details[aria-label="This session\'s sub-sessions and subagents"]')!;
    expect(details.querySelector('[data-delegated-count]')!.textContent).toBe('1 sub-session working · 1 subagent working');
    await act(async () => details.querySelector('summary')!.click());
    expect([...details.querySelectorAll('[data-sub-session-id]')].map(row => row.getAttribute('data-sub-session-id'))).toEqual(['mine']);
    await act(async () => details.querySelector<HTMLButtonElement>('[data-sub-session-id="mine"]')!.click());
    expect(opened).toEqual(['mine']);
  });

  it('shows a sub-session at work even when the session has no subagent, in Chinese', async () => {
    const container = await render(<LocaleContext.Provider value="zh"><TaskDirectoryContext.Provider value={directory([])}>
      <AgentTimeline state={state([], [entry(1, 'turn', 'Delegated')])} /></TaskDirectoryContext.Provider></LocaleContext.Provider>);
    const details = container.querySelector<HTMLDetailsElement>('details[aria-label="这段会话的子会话和子代理"]')!;
    expect(details.querySelector('summary')!.textContent).toContain('1 个子会话在工作');
    expect(details.querySelector('summary')!.textContent).not.toContain('现在没有在工作的');
  });
});
