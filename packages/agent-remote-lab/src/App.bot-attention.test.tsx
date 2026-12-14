import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import * as pushDevice from './kernel/usePushDevice.js';
import type { PushDeviceControls } from './kernel/usePushDevice.js';
import { botGroup, botTarget, mountBotApp, seedGroup, until } from './test/bot-mode-fixtures.js';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear(); sessionStorage.clear(); history.replaceState(null, '', '/'); });

const host = { hostId: 'local', online: true, confirmedAgeMs: 0 };
const state = (id: string, value: 'running' | 'waiting' | 'idle', extra: { replyAt?: number; preview?: string } = {}) => {
  const { title: _title, ...session } = botTarget(id);
  return { ...session, state: value, ageMs: 0, ...extra };
};

it('follows bots through the shared channel without a stream each and reminds of the ones not on screen', async () => {
  const scope = 'http://localhost/u/bot-shared-attention/';
  seedGroup(scope, botGroup('A')); history.replaceState(null, '', '/?window=A');
  const notices: Array<{ title: string; options: NotificationOptions }> = [];
  vi.stubGlobal('Notification', class { static permission = 'granted'; close() {} constructor(readonly title: string, readonly options: NotificationOptions) { notices.push(this); } });
  const app = await mountBotApp(scope, { hosted: true });
  // Each row says its bot's state in one sentence; screen readers hear it too.
  const status = (name: string) => [...app.container.querySelectorAll<HTMLElement>('[aria-label="Chats"] .lab-bot-row')]
    .find(item => item.querySelector('.lab-bot-name')?.textContent === name)?.querySelector('.lab-bot-sentence')?.getAttribute('data-state') ?? '';
  try {
    await until(() => expect(app.workspace().window?.id).toBe('A'));
    await app.switchMode('bot');
    await act(async () => app.button('A1').click());
    await until(() => expect(app.container.querySelector('.lab-bot-conversation [role="textbox"]')).not.toBeNull());
    await act(async () => app.emitStates({ snapshot: true, hosts: [host], states: [state('A1', 'running'), state('A2', 'running')] }));
    await until(() => expect(status('A2')).toBe('working'));
    // No bot is followed through a stream of its own.
    expect(app.activityListeners.size).toBe(0);
    await act(async () => app.emitStates({ states: [state('A1', 'idle', { replyAt: 5, preview: 'Done.' }), state('A2', 'waiting')] }));
    await until(() => expect(status('A2')).toBe('needs_you'));
    // A1 is on screen: no reminder for it.
    await until(() => expect(notices.map(notice => [notice.title, notice.options.body])).toEqual([['A2 needs you', undefined]]));
    await act(async () => app.emitStates({ states: [state('A2', 'running')] }));
    await act(async () => app.emitStates({ states: [state('A2', 'idle', { replyAt: 9, preview: 'Shipped.' })] }));
    // The push format: the assistant's name and the start of its unread reply.
    await until(() => expect(notices.map(notice => [notice.title, notice.options.body])).toEqual([['A2 needs you', undefined], ['A2 finished', 'Shipped.']]));
  } finally { await app.close(); }
});

it("shows each bot's latest reply and time, a dot while it is unread, and marks it read once its conversation is on screen", async () => {
  const scope = 'http://localhost/u/bot-unread/';
  seedGroup(scope, botGroup('A')); history.replaceState(null, '', '/?window=A');
  const app = await mountBotApp(scope, { hosted: true });
  const row = (name: string) => [...app.container.querySelectorAll<HTMLElement>('[aria-label="Chats"] .lab-bot-row')]
    .find(item => item.querySelector('.lab-bot-name')?.textContent === name);
  try {
    await until(() => expect(app.workspace().window?.id).toBe('A'));
    await app.switchMode('bot');
    const today = new Date(); today.setHours(10, 42, 0, 0);
    await act(async () => {
      app.emitReads({ snapshot: true, since: today.getTime() - 60_000, reads: [] });
      app.emitStates({ snapshot: true, hosts: [host], states: [state('A1', 'idle', { replyAt: today.getTime(), preview: 'Release notes are ready.' }), state('A2', 'idle', { replyAt: today.getTime() - 120_000, preview: 'Old news.' })] });
    });
    await until(() => expect(row('A1')?.querySelector('.lab-bot-sentence')?.textContent).toBe('Release notes are ready.'));
    expect(row('A1')!.querySelector('.lab-bot-time')!.textContent).toBe(today.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }));
    // A1 replied after positions started and was never read: a dot, never a number. A2's reply came before.
    expect(row('A1')!.dataset.unread).toBe('true');
    expect(row('A1')!.querySelector('.lab-bot-unread')).not.toBeNull();
    expect(row('A1')!.textContent).not.toMatch(/\b1\b/);
    expect(row('A2')!.dataset.unread).toBeUndefined();
    // Opening A1 marks it read up to its reply, for every device.
    await act(async () => row('A1')!.click());
    await until(() => expect(app.markedReads).toEqual([{ nativeSessionId: 'A1', readAt: today.getTime() }]));
    await until(() => expect(row('A1')!.dataset.unread).toBeUndefined());
    // A newer reply while A1 is on screen is read at once; one marked on another device clears A2's dot here.
    await act(async () => app.emitStates({ states: [state('A2', 'idle', { replyAt: today.getTime() + 1_000, preview: 'New from A2.' })] }));
    await until(() => expect(row('A2')!.dataset.unread).toBe('true'));
    await act(async () => app.emitReads({ reads: [{ hostId: 'local', providerId: 'recorded', nativeSessionId: 'A2', readAt: today.getTime() + 1_000 }] }));
    await until(() => expect(row('A2')!.dataset.unread).toBeUndefined());
  } finally { await app.close(); }
});

it('marks a reply read as its conversation on screen renders it, before its Host shares the reply, at the time the Host dates it', async () => {
  const scope = 'http://localhost/u/bot-read-on-render/';
  seedGroup(scope, botGroup('A')); history.replaceState(null, '', '/?window=A');
  const repliedAt = Date.parse('2026-12-12T22:34:27.921Z');
  const entry = (seq: number, type: 'user_message' | 'assistant_message', text: string, timestamp: string) => ({ providerId: 'recorded', seqStart: seq, seqEnd: seq, timestamp, turnId: 'A1-turn',
    resources: [], collapsed: [], sourceSeqRanges: [{ startSeq: seq, endSeq: seq }], item: { type, text } });
  const app = await mountBotApp(scope, { hosted: true, timeline: [entry(1, 'user_message', 'Reply with ARRIVAL.', '2026-12-12T22:34:25.000Z'),
    entry(2, 'assistant_message', 'ARRIVAL', '2026-12-12T22:34:27.921Z'), entry(3, 'assistant_message', '  ', '2026-12-12T22:34:29.000Z')] });
  const row = (name: string) => [...app.container.querySelectorAll<HTMLElement>('[aria-label="Chats"] .lab-bot-row')]
    .find(item => item.querySelector('.lab-bot-name')?.textContent === name);
  try {
    await until(() => expect(app.workspace().window?.id).toBe('A'));
    await app.switchMode('bot');
    await act(async () => app.emitReads({ snapshot: true, since: repliedAt - 60_000, reads: [] }));
    await act(async () => row('A1')!.click());
    // No reply facts have arrived: the rendered reply is the position, so another device or a later visit never sees it unread.
    await until(() => expect(app.markedReads).toEqual([{ nativeSessionId: 'A1', readAt: repliedAt }]));
    // The Host's facts for the same reply move nothing.
    await act(async () => app.emitStates({ snapshot: true, hosts: [host], states: [state('A1', 'idle', { replyAt: repliedAt, preview: 'ARRIVAL' })] }));
    await until(() => expect(row('A1')?.querySelector('.lab-bot-sentence')?.textContent).toBe('ARRIVAL'));
    expect(row('A1')!.dataset.unread).toBeUndefined();
    expect(app.markedReads).toEqual([{ nativeSessionId: 'A1', readAt: repliedAt }]);
  } finally { await app.close(); }
});

it('shows the live line while a bot works, in its conversation, and says it in its row and its top bar', async () => {
  const scope = 'http://localhost/u/bot-typing/';
  seedGroup(scope, botGroup('A')); history.replaceState(null, '', '/?window=A');
  const app = await mountBotApp(scope, { hosted: true });
  const typing = () => app.container.querySelector('.lab-bot-conversation .agent-turn-status [role="status"]');
  const row = (name: string) => [...app.container.querySelectorAll<HTMLElement>('[aria-label="Chats"] .lab-bot-row')].find(item => item.querySelector('.lab-bot-name')?.textContent === name);
  try {
    await until(() => expect(app.workspace().window?.id).toBe('A'));
    await app.switchMode('bot');
    await act(async () => app.button('A1').click());
    await until(() => expect(app.container.querySelector('.lab-bot-conversation [role="textbox"]')).not.toBeNull());
    expect(typing()).toBeNull();
    await act(async () => app.emitStatus('agent-A1', 'running'));
    await until(() => expect(typing()?.textContent).toBe('A1 is working'));
    // Waiting for the owner, or finishing, ends it.
    await act(async () => app.emitStatus('agent-A1', 'waiting'));
    await until(() => expect(typing()).toBeNull());
    await act(async () => app.emitStatus('agent-A1', 'running'));
    await until(() => expect(typing()).not.toBeNull());
    await act(async () => app.emitStatus('agent-A1', 'idle'));
    await until(() => expect(typing()).toBeNull());
    // A working bot's row says so in its sentence, and its avatar works; the top bar says its state.
    await act(async () => app.emitStates({ snapshot: true, hosts: [host], states: [state('A1', 'waiting'), state('A2', 'running', { replyAt: 1, preview: 'Looking.' })] }));
    await until(() => expect(row('A2')?.querySelector('.lab-bot-sentence')?.textContent).toBe('Working on it'));
    expect(row('A2')!.querySelector<HTMLElement>('.orchard-avatar')?.dataset.mood).toBe('working');
    expect(row('A2')!.getAttribute('aria-description')).toContain('Working on it');
    // The row says what it wants in a sentence; the top bar says the state, from the same shared feeds. A1's own conversation is on screen, and
    // it is the session's state on this page (conversation-column V27): it says the same as the Host.
    await act(async () => app.emitStatus('agent-A1', 'waiting'));
    await until(() => expect(app.container.querySelector('.lab-assistant-top-bar .lab-assistant-sentence')?.textContent).toBe('Needs you'));
    expect(row('A1')!.querySelector('.lab-bot-sentence')!.textContent).toBe('Wants to ask you something');
  } finally { await app.close(); }
});

it("shows the state of a session this page does not observe in the Windows list, from the shared channel", async () => {
  const scope = 'http://localhost/u/window-list-states/';
  seedGroup(scope, botGroup('A')); seedGroup(scope, botGroup('B')); history.replaceState(null, '', '/?window=A');
  const app = await mountBotApp(scope, { hosted: true });
  const row = () => app.container.querySelector<HTMLElement>('[data-window-row="B"]');
  try {
    await until(() => expect(app.workspace().window?.id).toBe('A'));
    await until(() => expect(row()).not.toBeNull());
    await act(async () => app.emitStates({ snapshot: true, hosts: [host], states: [state('B1', 'idle')] }));
    expect(row()!.querySelector('.lab-bot-status[data-attention]')).toBeNull();
    await act(async () => app.emitStates({ states: [state('B1', 'waiting')] }));
    await until(() => expect(row()!.querySelector('.lab-bot-status[data-attention]')?.textContent).toBe('Needs you'));
    await act(async () => app.emitStates({ states: [state('B1', 'running')] }));
    await until(() => expect(row()!.querySelector('.lab-bot-status')?.textContent).toBe('Working'));
    expect(row()!.querySelector('.lab-bot-status[data-attention]')).toBeNull();
  } finally { await app.close(); }
});

it.each([
  ['push is on: the Relay pushes, and the page shows none of its own', {}, []],
  ['push is on but its renewal waits out a passing fault: the page shows its own', { retrying: true as const }, ['A2 needs you', 'A2 finished']],
])('leaves an assistant\'s reminders to push while %s', async (_name, renewal, shown) => {
  const scope = 'http://localhost/u/bot-push-on/';
  seedGroup(scope, botGroup('A')); history.replaceState(null, '', '/?window=A');
  const pushOn: PushDeviceControls = { availability: 'available', status: 'on', ...renewal, enable() {}, disable() {}, previews: true, setPreviews() {} };
  vi.spyOn(pushDevice, 'usePushDevice').mockReturnValue(pushOn);
  const notices: string[] = [];
  vi.stubGlobal('Notification', class { static permission = 'granted'; close() {} constructor(readonly title: string) { notices.push(title); } });
  const app = await mountBotApp(scope, { hosted: true });
  const status = (name: string) => [...app.container.querySelectorAll<HTMLElement>('[aria-label="Chats"] .lab-bot-row')]
    .find(item => item.querySelector('.lab-bot-name')?.textContent === name)?.querySelector('.lab-bot-sentence')?.getAttribute('data-state') ?? '';
  try {
    await until(() => expect(app.workspace().window?.id).toBe('A'));
    await app.switchMode('bot');
    await act(async () => app.button('A1').click());
    await act(async () => app.emitStates({ snapshot: true, hosts: [host], states: [state('A1', 'running'), state('A2', 'running')] }));
    await until(() => expect(status('A2')).toBe('working'));
    // A2 is off screen: with push off the page reminds of it (the test above); with push on the Relay's push does, and the page not.
    await act(async () => app.emitStates({ states: [state('A2', 'waiting')] }));
    await until(() => expect(status('A2')).toBe('needs_you'));
    await act(async () => app.emitStates({ states: [state('A2', 'running')] }));
    await act(async () => app.emitStates({ states: [state('A2', 'idle', { replyAt: 9, preview: 'Shipped.' })] }));
    await until(() => expect(status('A2')).not.toBe('working'));
    await act(() => new Promise(resolve => setTimeout(resolve, 50)));
    expect(notices).toEqual(shown);
  } finally { await app.close(); }
});
