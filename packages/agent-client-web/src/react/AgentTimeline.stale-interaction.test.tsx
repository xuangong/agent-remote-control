// @vitest-environment jsdom
import { act } from 'react';
import { expect, it, vi } from 'vitest';
import type { AgentInteractionRequest } from '@orchardworks/agent-remote-protocol';
import { createReplicaState, type AgentReplicaState } from '@orchardworks/agent-client';
import { render } from '../test/setup.js';
import { AgentTimeline } from './AgentTimeline.js';

const approval = (requestId: string): AgentInteractionRequest => ({ kind: 'tool_approval', requestId, toolCallId: `call-${requestId}`, toolName: 'Bash', summary: 'Run a command',
  detail: { type: 'shell', command: 'echo $HOME' }, allowedDecisions: ['allow', 'deny'], allowScopes: ['once'] });

function waiting(...requests: AgentInteractionRequest[]): AgentReplicaState {
  const base = createReplicaState();
  return { ...base, agent: { id: 'agent', providerId: 'claude', createdAt: '2026-12-04T05:00:00Z', updatedAt: '2026-12-04T05:00:00Z', status: 'waiting', activeTurn: null, pendingInteractions: requests,
    capabilities: { history: true, sendMessage: true, steer: false, cancel: true, readResource: false, interactions: { question: true, toolApproval: true, planApproval: true } },
    runtimeInfo: { providerId: 'claude', sessionId: 'native', status: 'waiting' } }, pendingInteractions: requests, timeline: { ...base.timeline, epoch: 'e', initialized: true } };
}
const stale = () => Object.assign(new Error('Interaction request is no longer pending.'), { code: 'stale_interaction' });
const click = (container: HTMLElement, text: string) => act(async () => [...container.querySelectorAll('button')].find(button => button.textContent === text)!.click());

it('turns a refused card into a notice, reports it with the requests the timeline still showed, and offers Continue when it was the only one', async () => {
  const onStale = vi.fn(), onContinue = vi.fn().mockResolvedValue(undefined);
  const container = await render(<AgentTimeline state={waiting(approval('r1'))} onInteractionResponse={async () => { throw stale(); }} onInteractionStale={onStale} onInteractionContinue={onContinue} />);
  await click(container, 'Allow');
  expect(container.querySelector('.agent-interaction-ended')?.textContent).toContain('no longer pending');
  expect(onStale).toHaveBeenCalledWith({ request: approval('r1'), refusedBy: 'controller', held: ['r1'] });
  await click(container, 'Continue');
  expect(onContinue).toHaveBeenCalledOnce();
});

it('offers no Continue on a refused card while another request still waits for the person', async () => {
  const container = await render(<AgentTimeline state={waiting(approval('r1'), approval('r2'))} onInteractionResponse={async () => { throw stale(); }} onInteractionContinue={async () => undefined} />);
  await act(async () => container.querySelectorAll<HTMLButtonElement>('[data-decision], .agent-interaction-card button')[0]!.click());
  const buttons = [...container.querySelectorAll('button')].map(button => button.textContent);
  expect(container.querySelector('.agent-interaction-ended')).not.toBeNull();
  expect(buttons).not.toContain('Continue');
});
