// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { createReplicaState, type AgentReplicaState } from '@orchardworks/agent-client';
import { TimelineRows } from '@orchardworks/agent-client/testing';
import { assistantMessageText, type BotThread, type BotThreadMessage } from '@orchardworks/agent-remote-protocol';
import { render } from '../test/setup.js';
import { AgentTimeline } from './AgentTimeline.js';
import { TaskDirectoryContext, type TaskDirectory } from './TaskDirectory.js';

// A bot asks another bot and forwards its answer; the Relay's thread is a stub that answers the same messages the timeline's frames carry.
const me = 'b_' + 'a'.repeat(32), press = 'b_' + 'b'.repeat(32);
const start = Date.parse('2026-12-09T10:00:00Z');
const asked: BotThreadMessage = { id: 'm000000000001', from: me, to: press, text: 'When does the release go out?', at: start + 2_500, delivered: start + 3_000, seen: start + 3_500, steered: true };
const answer: BotThreadMessage = { id: 'm000000000002', from: press, to: me, text: 'Thursday 10:00.', at: start + 50_000, replyTo: asked.id, final: true };

function conversation(): AgentReplicaState {
  const rows = new TimelineRows('claude', start);
  rows.user('When does the press release go out?', { key: 'u1', turnId: 't1', at: start + 1_000 } as never);
  rows.assistant('Let me ask the press officer.', { key: 'n1', turnId: 't1' });
  rows.tool('mcp__agent_remote__message', { type: 'other', description: 'mcp__agent_remote__message' }, 'completed', { key: 'send1', turnId: 't1' });
  rows.assistant('I asked; I will forward the answer.', { key: 'a1', turnId: 't1' });
  rows.add({ type: 'user_message', text: assistantMessageText({ messageId: answer.id, from: 'Press Officer', replyTo: asked.id, final: true, body: answer.text }), messageId: 'u2' }, { key: 'u2', turnId: 't2', at: start + 60_000 });
  rows.add({ type: 'assistant_message', text: 'Thursday at ten.', messageId: 'a2' }, { key: 'a2', turnId: 't2', at: start + 61_000 });
  const base = createReplicaState();
  return { ...base, agent: { id: 'agent', providerId: 'claude', createdAt: '2026-12-09T10:00:00Z', updatedAt: '2026-12-09T10:00:00Z', status: 'idle', activeTurn: null, pendingInteractions: [],
    capabilities: { history: true, sendMessage: true, steer: false, cancel: true, readResource: true, interactions: { question: true, toolApproval: true, planApproval: true } },
    runtimeInfo: { providerId: 'claude', sessionId: 'native', status: 'idle' } },
  timeline: { ...base.timeline, epoch: 'e', initialized: true, entries: rows.entries, nextSeq: rows.entries.length + 1 } };
}
function directory(read = vi.fn(async (_botId: string, query?: { with?: string }): Promise<BotThread> => ({ botId: me, ...(query?.with ? { with: query.with } : {}), messages: [asked, answer] }))): TaskDirectory {
  return { canOpen: () => false, open: () => {}, owned: () => [], act: async () => {}, botThreads: { read }, botFace: botId => botId === press ? { name: 'Press Officer' } : botId === me ? { name: 'OrchardBot' } : undefined,
    bots: () => [{ botId: press, name: 'Press Officer' }] };
}
async function show(list = directory()) {
  const container = await render(<TaskDirectoryContext.Provider value={list}><AgentTimeline state={conversation()} processMode="concise" assistant={{ name: 'OrchardBot', botId: me }} /></TaskDirectoryContext.Provider>);
  // The Relay's thread is read a moment after the timeline shows.
  await act(async () => { await vi.advanceTimersByTimeAsync(1_100); });
  return container;
}
const markers = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>('.agent-exchange-markers li')];

afterEach(() => { vi.useRealTimers(); localStorage.clear(); });

it('shows a message to and a message from the other bot as marker lines in place of the frame and the send call', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.setSystemTime(start + 120_000);
  const container = await show();
  expect(markers(container).map(item => [item.dataset.exchangeWith, item.dataset.exchangeDirection, item.textContent])).toEqual([
    [press, 'out', 'Message to Press Officer · joined the running turn'],
    [press, 'in', 'Message from Press Officer']]);
  // The frame the Relay wrote is not shown as an entry of its own, and the send call left the work.
  expect(container.textContent).not.toContain('This is a message from another bot');
  expect(container.querySelector('[data-message-ids]')).not.toBeNull();
  expect(container.textContent).not.toContain('mcp__agent_remote__message');
  // The bot's words to the person stay bubbles.
  expect(container.textContent).toContain('I asked; I will forward the answer.');
  expect(container.textContent).toContain('Thursday at ten.');
});

it('opens the read-only thread with the other bot, both sides oldest first with receipts, and clears the unread dot', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.setSystemTime(start + 120_000);
  const read = vi.fn(async (_botId: string, query?: { with?: string }): Promise<BotThread> => ({ botId: me, ...(query?.with ? { with: query.with } : {}), messages: [asked, answer] }));
  const container = await show(directory(read));
  const inbound = () => markers(container)[1]!.querySelector<HTMLButtonElement>('button')!;
  expect(inbound().hasAttribute('data-unread')).toBe(true);
  await act(async () => { inbound().click(); await vi.advanceTimersByTimeAsync(0); });
  // The thread view loads on the tap, in its own chunk.
  for (let tries = 0; tries < 20 && !document.querySelector('.agent-thread-message'); tries++) await act(async () => { await import('./exchanges/TwoPartyThread.js'); await vi.advanceTimersByTimeAsync(10); });
  expect(read).toHaveBeenCalledWith(me, { with: press });
  const thread = document.querySelector<HTMLElement>('.agent-thread')!;
  expect(thread.dataset.threadWith).toBe(press);
  expect(thread.querySelector('.orchard-badge')?.textContent).toContain('Read-only');
  expect([...thread.querySelectorAll<HTMLElement>('.agent-thread-message')].map(item => [item.dataset.side, item.querySelector('.agent-thread-text')?.textContent])).toEqual([
    ['mine', 'When does the release go out?'], ['theirs', 'Thursday 10:00.']]);
  expect(thread.querySelector('[data-receipt]')?.textContent).toBe('Answered');
  expect(thread.querySelector('textarea, [contenteditable="true"]')).toBeNull();
  expect(inbound().hasAttribute('data-unread')).toBe(false);
  expect(inbound().hasAttribute('data-current')).toBe(true);
  // The footer's button sends the person back to the bot's conversation and closes the thread.
  await act(async () => { thread.querySelector<HTMLButtonElement>('.agent-thread-footer button')!.click(); });
  expect(document.querySelector('.agent-thread')).toBeNull();
});

it('keeps the frames as markers when the Relay cannot answer, and the send call in the work it cannot account for', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  const container = await show(directory(vi.fn(async () => { throw new Error('offline'); })));
  expect(markers(container).map(item => item.dataset.exchangeDirection)).toEqual(['in']);
  // The send call the Relay could not account for stays a step of the work: the work line counts one more step than where the Relay recorded it.
  const unaccounted = container.querySelector('.agent-work-line')!.textContent;
  const accounted = (await show()).querySelector('.agent-work-line')!.textContent;
  expect(unaccounted).not.toBe(accounted);
});

it('changes nothing in a conversation that is no bot\'s', async () => {
  const container = await render(<TaskDirectoryContext.Provider value={directory()}><AgentTimeline state={conversation()} processMode="concise" assistant={{ name: 'Claude' }} /></TaskDirectoryContext.Provider>);
  expect(markers(container)).toHaveLength(0);
  expect(container.querySelector('details.agent-assistant-messages, .orchard-activity-group')).not.toBeNull();
});
