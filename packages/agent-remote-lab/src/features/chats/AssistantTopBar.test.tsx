import { expect, it } from 'vitest';
import { render } from '../../test/setup.js';
import type { ConversationSync } from '@orchardworks/agent-client';
import { AssistantTopBar } from './AssistantTopBar.js';

const bar = (status: { state: 'idle' | 'working' | 'needs_you' | 'failed' | 'unknown'; sentence: string }) =>
  <AssistantTopBar id="a" name="Chief" status={{ ...status, mood: 'idle' }} detailsOpen={false} onToggleDetails={() => {}} />;
const sentence = (container: HTMLElement) => container.querySelector('.lab-assistant-sentence')?.textContent;

it('says the state under the name, never the text of the latest reply', async () => {
  expect(sentence(await render(bar({ state: 'idle', sentence: 'Done reading, I have 3 thoughts' })))).toBe('Idle');
  expect(sentence(await render(bar({ state: 'unknown', sentence: 'Morning briefing: Main is green' })))).toBe('Idle');
  expect(sentence(await render(bar({ state: 'working', sentence: 'Working on it' })))).toBe('Working');
  expect(sentence(await render(bar({ state: 'needs_you', sentence: 'Wants to ask you something' })))).toBe('Waiting for you');
});

it('keeps the sentence of a state that is not a message, and describes the button by it', async () => {
  const container = await render(bar({ state: 'failed', sentence: 'Something went wrong' }));
  expect(sentence(container)).toBe('Something went wrong');
  const button = container.querySelector('button')!;
  expect(document.getElementById(button.getAttribute('aria-describedby')!)?.textContent).toBe('Something went wrong');
});

it('says it is syncing, or that it shows saved history offline, in place of the assistant\'s state, and goes back to the state when caught up', async () => {
  const withSync = (sync?: ConversationSync) =>
    <AssistantTopBar id="a" name="Chief" status={{ state: 'needs_you', sentence: 'x', mood: 'needs_you' }} sync={sync} detailsOpen={false} onToggleDetails={() => {}} />;
  const syncing = await render(withSync('syncing'));
  expect(sentence(syncing)).toBe('Syncing…');
  expect(syncing.querySelector('.lab-assistant-sentence')?.getAttribute('data-sync')).toBe('syncing');
  expect(sentence(await render(withSync('offline_saved')))).toBe('Offline, showing saved history');
  const preparing = await render(withSync('preparing'));
  expect(sentence(preparing)).toBe('Preparing…');
  expect(preparing.querySelector('.lab-assistant-sentence')?.getAttribute('data-sync')).toBe('preparing');
  expect(sentence(await render(withSync('host_offline')))).toBe('Computer offline');
  const caughtUp = await render(withSync(undefined));
  expect(sentence(caughtUp)).toBe('Waiting for you');
  expect(caughtUp.querySelector('.lab-assistant-sentence')?.hasAttribute('data-sync')).toBe(false);
});

it('speaks the sync state when the assistant has no state yet', async () => {
  const container = await render(<AssistantTopBar id="a" name="Chief" sync="syncing" detailsOpen={false} onToggleDetails={() => {}} />);
  expect(sentence(container)).toBe('Syncing…');
});
