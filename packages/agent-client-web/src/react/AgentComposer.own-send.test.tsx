// @vitest-environment jsdom
// The composer tells its conversation the moment it takes one of the person's messages, so the conversation can show it at the latest
// (conversation-column V25): a message sent now, one that waits for the session, and one kept for an offline Host.
import { act } from 'react';
import { expect, it, vi } from 'vitest';
import { render } from '../test/setup.js';
import { AgentComposer, type AgentComposerProps } from './AgentComposer.js';
import { createReplicaState, remoteSessionState, type AgentReplicaState, type RemoteSessionStatus } from '@orchardworks/agent-client';

const state: AgentReplicaState = { ...createReplicaState(), timeline: { ...createReplicaState().timeline, initialized: true }, agent: {
  id: 'one', providerId: 'test', createdAt: '2026-12-14T00:00:00Z', updatedAt: '2026-12-14T00:00:00Z', status: 'idle', activeTurn: null,
  capabilities: { history: true, sendMessage: true, queueMessage: true, steer: false, cancel: true, commands: true, readResource: false },
  pendingInteractions: [], runtimeInfo: { providerId: 'test', status: 'idle' },
} };

async function setup(props: Partial<AgentComposerProps> & { connection?: RemoteSessionStatus } = {}) {
  const { connection = 'ready', ...rest } = props;
  const ownSend = vi.fn();
  const container = await render(<AgentComposer state={state} sessionState={remoteSessionState(state, connection)}
    onSendMessage={async () => {}} onOwnSend={ownSend} {...rest} />);
  const type = (text: string) => act(async () => {
    const input = container.querySelector('textarea')!;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const send = () => act(async () => container.querySelector<HTMLButtonElement>('[data-testid="prompt-submit"]')!.click());
  return { ownSend, type, send };
}

it('tells the conversation once for each message the person sends', async () => {
  const view = await setup();
  await view.type('Check the build.');
  await view.send();
  expect(view.ownSend).toHaveBeenCalledTimes(1);
  await view.type('And the release notes.');
  await view.send();
  expect(view.ownSend).toHaveBeenCalledTimes(2);
});

it('tells the conversation of a message that waits for the session', async () => {
  const view = await setup({ connection: 'disconnected' });
  await view.type('Check the build.');
  await view.send();
  expect(view.ownSend).toHaveBeenCalledTimes(1);
});

it('tells the conversation of a message kept for an offline Host', async () => {
  const later = vi.fn(async () => {});
  const view = await setup({ sendLater: { label: 'Send when Mac mini is back', send: later } });
  await view.type('Check the build.');
  await view.send();
  expect(later).toHaveBeenCalledWith('Check the build.');
  expect(view.ownSend).toHaveBeenCalledTimes(1);
});

it('tells nothing when nothing was sent', async () => {
  const view = await setup();
  await view.type('   ');
  await view.send();
  expect(view.ownSend).not.toHaveBeenCalled();
});
