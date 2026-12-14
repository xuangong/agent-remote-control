import { expect, it } from 'vitest';
import { render } from '../../test/setup.js';
import type { ConversationSync } from '@orchardworks/agent-client';
import { AssistantTopBar } from './AssistantTopBar.js';
import type { ConnectionView } from '../../kernel/connection-title.js';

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
  expect(sentence(await render(withSync('host_offline')))).toBe('Computer offline');
  const caughtUp = await render(withSync(undefined));
  expect(sentence(caughtUp)).toBe('Waiting for you');
  expect(caughtUp.querySelector('.lab-assistant-sentence')?.hasAttribute('data-sync')).toBe(false);
});

it('speaks the sync state when the assistant has no state yet', async () => {
  const container = await render(<AssistantTopBar id="a" name="Chief" sync="syncing" detailsOpen={false} onToggleDetails={() => {}} />);
  expect(sentence(container)).toBe('Syncing…');
});

// Presence words on the second line.
import { presenceView } from '../../kernel/bot-presence-view.js';
import { translator } from '@orchardworks/agent-client';
import { LocaleContext } from '@orchardworks/agent-client-web/react';

const viewOf = (facts: Partial<Parameters<typeof presenceView>[0]>, locale: 'en' | 'zh' = 'en') =>
  presenceView({ activity: 'idle', asleep: false, host: { online: true, name: 'Mac mini' }, residency: { resident: true }, ...facts }, translator(locale))!;
const presentBar = (presence: ReturnType<typeof viewOf>, sync?: ConversationSync) =>
  <AssistantTopBar id="a" name="Chief" status={{ state: 'idle', sentence: 'x', mood: 'idle' }} presence={presence} sync={sync} detailsOpen={false} onToggleDetails={() => {}} />;

it('says the presence word under the name, with the reason in the tooltip, and the dot on the avatar', async () => {
  const online = await render(presentBar(viewOf({})));
  expect(sentence(online)).toBe('Online');
  expect(online.querySelector('.orchard-presence-dot')?.getAttribute('data-presence')).toBe('online');
  expect(sentence(await render(presentBar(viewOf({ residency: { resident: false } }))))).toBe('Dormant');
  expect(sentence(await render(presentBar(viewOf({ activity: 'running' }))))).toBe('Working');
  expect(sentence(await render(presentBar(viewOf({ activity: 'waiting' }))))).toBe('Needs you');
  const offline = await render(presentBar(viewOf({ host: { online: false, name: 'Mac mini' }, activity: 'offline' })));
  expect(sentence(offline)).toBe('Offline');
  expect(offline.querySelector('.lab-assistant-sentence')?.getAttribute('title')).toBe('Offline · Mac mini is offline');
});

it('says it in Chinese, adds the Resting mark, and lets the sync words take over while they apply', async () => {
  expect(sentence(await render(<LocaleContext.Provider value="zh">{presentBar(viewOf({ residency: { resident: false } }, 'zh'))}</LocaleContext.Provider>))).toBe('休眠');
  expect(sentence(await render(presentBar(viewOf({ residency: { resident: false }, asleep: true }))))).toBe('Dormant · Resting');
  expect(sentence(await render(presentBar(viewOf({}), 'syncing')))).toBe('Syncing…');
});

it('names no runtime state: a dormant bot whose runtime is starting is Dormant until its presence changes, and the sync words have no word for a runtime', async () => {
  const dormant = await render(presentBar(viewOf({ residency: { resident: false } })));
  expect(sentence(dormant)).toBe('Dormant');
  expect(dormant.querySelector('.lab-assistant-sentence')?.getAttribute('data-presence')).toBe('dormant');
  expect(dormant.querySelector('.lab-assistant-sentence')?.hasAttribute('data-sync')).toBe(false);
  expect(sentence(await render(presentBar(viewOf({}))))).toBe('Online');
});

it('says the connection in the title while it is down, never Working, and keeps the state as the last one known with its age', async () => {
  const lastLiveAt = Date.UTC(2026, 11, 12, 8, 0);
  const presence = presenceView({ activity: 'running', asleep: false, residency: { resident: true }, host: { online: true } }, translator('en'));
  const withConnection = (connection?: ConnectionView) => <AssistantTopBar id="a" name="Chief" status={{ state: 'working', sentence: 'Working on it', mood: 'working' }}
    {...(presence ? { presence } : {})} {...(connection ? { connection } : {})} detailsOpen={false} onToggleDetails={() => {}} />;
  expect(presence?.label).toBe('Working');
  const waiting = await render(withConnection({ state: 'waiting_network', lastLiveAt, now: lastLiveAt + 150_000 }));
  const line = waiting.querySelector('.lab-assistant-sentence')!;
  expect(line.textContent).toBe('Waiting for network…');
  expect(line.getAttribute('data-connection')).toBe('waiting_network');
  expect(line.hasAttribute('data-presence')).toBe(false);
  expect(line.getAttribute('title')).toBe('Last known: Working, 2 min ago');
  // The button is described by the connection and the last known state; the dot's name says it is the last known one too.
  const button = waiting.querySelector('button')!;
  expect(document.getElementById(button.getAttribute('aria-describedby')!)?.getAttribute('aria-description')).toBe('Last known: Working, 2 min ago');
  expect(waiting.querySelector('.orchard-presence-dot')?.getAttribute('aria-label')).toMatch(/^Last known: Working/);
  expect(waiting.textContent).not.toContain('Working');
  expect(sentence(await render(withConnection({ state: 'connecting', lastLiveAt, now: lastLiveAt + 10_000 })))).toBe('Connecting…');
  // Back online, the state is current again.
  const live = await render(withConnection(undefined));
  expect(sentence(live)).toBe('Working');
  expect(live.querySelector('.lab-assistant-sentence')?.getAttribute('data-presence')).toBe('working');
});

it('says Connecting, never Offline, while the page has not been live since it loaded, and every other word as it is (N23, T13)', async () => {
  const t = translator('en');
  const offline = presenceView({ activity: 'offline', asleep: false, host: { online: false, name: 'Mac mini' } }, t)!;
  const online = presenceView({ activity: 'idle', asleep: false, residency: { resident: true }, host: { online: true } }, t)!;
  const opened = (presence: ReturnType<typeof presenceView>, opening: boolean) => <AssistantTopBar id="a" name="Chief" status={{ state: 'host_offline', sentence: 'Mac mini is offline', mood: 'idle' } as never}
    {...(presence ? { presence } : {})} opening={opening} detailsOpen={false} onToggleDetails={() => {}} />;
  expect(offline.label).toBe('Offline');
  const connecting = await render(opened(offline, true));
  expect(sentence(connecting)).toBe('Connecting…');
  expect(connecting.querySelector('.lab-assistant-sentence')?.getAttribute('data-connection')).toBe('connecting');
  expect(connecting.querySelector('.lab-assistant-sentence')?.hasAttribute('title')).toBe(false);
  expect(connecting.querySelector('.orchard-presence-dot')).toBeNull();
  expect(connecting.textContent).not.toContain('Offline');
  // Without a presence, the sentence of an offline Host gives way the same.
  expect(sentence(await render(opened(undefined, true)))).toBe('Connecting…');
  // An online word is shown while the link opens; once live, a real Offline is said.
  expect(sentence(await render(opened(online, true)))).toBe('Online');
  expect(sentence(await render(opened(offline, false)))).toBe('Offline');
});
