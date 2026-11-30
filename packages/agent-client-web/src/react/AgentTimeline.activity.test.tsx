// @vitest-environment jsdom
import { act } from 'react';
import { expect, it } from 'vitest';
import { createReplicaState, type AgentReplicaState } from '@orchardworks/agent-client';
import { TimelineRows } from '@orchardworks/agent-client/testing';
import { assistantMessageText, itemChangedText, routineText, standingInstructionsText } from '@orchardworks/agent-remote-protocol';
import { render } from '../test/setup.js';
import { AgentTimeline } from './AgentTimeline.js';

function conversation(build: (rows: TimelineRows) => void): AgentReplicaState {
  const rows = new TimelineRows('claude', Date.parse('2026-11-30T09:00:00Z'));
  build(rows);
  const base = createReplicaState();
  return { ...base, agent: { id: 'agent', providerId: 'claude', createdAt: '2026-11-30T09:00:00Z', updatedAt: '2026-11-30T09:00:00Z', status: 'idle', activeTurn: null, pendingInteractions: [],
    capabilities: { history: true, sendMessage: true, steer: false, cancel: true, readResource: true, interactions: { question: true, toolApproval: true, planApproval: true } },
    runtimeInfo: { providerId: 'claude', sessionId: 'native', status: 'idle' } },
  timeline: { ...base.timeline, epoch: 'e', initialized: true, entries: rows.entries, nextSeq: rows.entries.length + 1 } };
}
const opening = (rows: TimelineRows) => {
  rows.user(standingInstructionsText('Watch the build.'), { key: 'e1', turnId: 't1' });
  rows.user(routineText({ name: 'work', detail: 'quiet', quiet: true, items: [] }), { key: 'e2', turnId: 't2' });
  rows.user(itemChangedText({ title: 'Track main', what: 'brief changed' }), { key: 'e3', turnId: 't3' });
  rows.user(assistantMessageText({ messageId: 'm000000000001', from: 'Tracker', body: 'Branch is cut.' }), { key: 'e4', turnId: 't4' });
  rows.user('Hello', { key: 'p1', turnId: 't5' });
  rows.assistant('Hi there.', { key: 'a1', turnId: 't5' });
};
const groups = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>('.orchard-activity-group')];

it('shows at most one Activity line before the first message, however many bookkeeping events came first', async () => {
  const container = await render(<AgentTimeline state={conversation(opening)} processMode="concise" />);
  const entries = [...container.querySelectorAll<HTMLElement>('.agent-timeline-entry')];
  const firstMessage = entries.findIndex(entry => entry.querySelector('.agent-message'));
  expect(firstMessage).toBe(1);
  expect(entries.slice(0, firstMessage).filter(entry => entry.querySelector('.orchard-activity-group'))).toHaveLength(1);
  expect(groups(container)).toHaveLength(1);
  expect(groups(container)[0]!.querySelector('.orchard-disclosure-button')?.textContent).toBe('4 background events');
  // Closed, none of the events is a line of its own.
  expect(container.querySelectorAll('details')).toHaveLength(0);
  expect(container.querySelector('.agent-message-user')?.textContent).toContain('Hello');
});

it('opens to every event, each on its own line, and closes again', async () => {
  const container = await render(<AgentTimeline state={conversation(opening)} processMode="concise" />);
  const toggle = () => groups(container)[0]!.querySelector<HTMLButtonElement>('.orchard-disclosure-button')!;
  await act(async () => toggle().click());
  expect(toggle().getAttribute('aria-expanded')).toBe('true');
  expect([...container.querySelectorAll('details summary')].map(summary => summary.textContent)).toEqual(['Standing instructions updated', 'Routine "work" is due', 'Item "Track main" changed', 'Message from Tracker']);
  expect(container.querySelectorAll('.orchard-activity-group')).toHaveLength(1);
  await act(async () => toggle().click());
  expect(container.querySelectorAll('details')).toHaveLength(0);
});

it('keeps a lone event on its turn and a routine that answered as its own turn after the line', async () => {
  const container = await render(<AgentTimeline state={conversation(rows => {
    rows.user(standingInstructionsText('Watch.'), { key: 'e1', turnId: 't1' });
    rows.user(routineText({ name: 'work', detail: 'due', quiet: false, items: [] }), { key: 'e2', turnId: 't2' });
    rows.assistant('Nothing new.', { key: 'a2', turnId: 't2' });
  })} processMode="concise" />);
  expect(groups(container)).toHaveLength(1);
  expect(container.querySelector('.agent-message-assistant')?.textContent).toContain('Nothing new.');
  const lone = await render(<AgentTimeline state={conversation(rows => { rows.user(standingInstructionsText('Watch.'), { key: 'e1', turnId: 't1' }); })} processMode="concise" />);
  expect(groups(lone)).toHaveLength(0);
  expect(lone.querySelector('details summary')?.textContent).toBe('Standing instructions updated');
});
