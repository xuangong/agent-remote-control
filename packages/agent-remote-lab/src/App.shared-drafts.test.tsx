import { holdTimers } from './test/held-timers.js';
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { botGroup, botTarget, mountBotApp, seedGroup, until } from './test/bot-mode-fixtures.js';
import { setPromptText } from './test/setup.js';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear(); sessionStorage.clear(); history.replaceState(null, '', '/'); });

const ref = (id: string) => { const { title: _title, ...session } = botTarget(id); return session; };

it("shares a bot's draft across devices: saved while typing, taken when idle, cleared once sent", async () => {
  // A draft is published 800 ms after the last keystroke. That wait runs on a held clock the test passes where the composer
  // has gone quiet, so text still being typed stays unpublished however slowly the steps run.
  const quiet = holdTimers([800]);
  const scope = 'http://localhost/u/bot-shared-drafts/';
  seedGroup(scope, botGroup('A')); history.replaceState(null, '', '/?window=A');
  const app = await mountBotApp(scope, { hosted: true });
  const input = () => app.container.querySelector<HTMLElement>('.lab-bot-conversation [role="textbox"]')!;
  const type = async (text: string) => { await act(async () => { setPromptText(input(), text); input().dispatchEvent(new Event('input', { bubbles: true })); }); };
  try {
    await until(() => expect(app.workspace().window?.id).toBe('A'));
    await app.switchMode('bot');
    await act(async () => app.emitDrafts({ snapshot: true, drafts: [{ ...ref('A1'), text: 'Written on the phone', revision: 5 }] }));
    await act(async () => app.button('A1').click());
    // The phone's draft appears in the empty composer.
    await until(() => expect(input()?.textContent).toBe('Written on the phone'));
    // Typing here is saved for every device shortly after the last keystroke.
    await type('Written on the phone, finished here');
    await act(async () => quiet.pass());
    await until(() => expect(app.savedDrafts).toEqual([{ nativeSessionId: 'A1', text: 'Written on the phone, finished here' }]));
    // A draft from another device does not replace text being typed here.
    await type('Still typing');
    await act(async () => app.emitDrafts({ drafts: [{ ...ref('A1'), text: 'From the tablet', revision: 2000 }] }));
    expect(input().textContent).toBe('Still typing');
    await act(async () => quiet.pass());
    await until(() => expect(app.savedDrafts.at(-1)).toEqual({ nativeSessionId: 'A1', text: 'Still typing' }));
    // Sending clears the draft for every device.
    await act(async () => app.container.querySelector<HTMLButtonElement>('.lab-bot-conversation [data-testid="prompt-submit"]')!.click());
    await until(() => expect(app.sendMessages.map(message => message.text)).toEqual(['Still typing']));
    await act(async () => quiet.pass());
    await until(() => expect(app.savedDrafts.at(-1)).toEqual({ nativeSessionId: 'A1', text: '' }));
    // An idle composer follows a draft started on another device.
    await act(async () => app.emitDrafts({ drafts: [{ ...ref('A1'), text: 'Next idea from the phone', revision: 9000 }] }));
    await until(() => expect(input().textContent).toBe('Next idea from the phone'));
  } finally { await app.close(); }
});

it('shows the draft of a bot that is not on screen in its row', async () => {
  const scope = 'http://localhost/u/bot-draft-rows/';
  seedGroup(scope, botGroup('A')); history.replaceState(null, '', '/?window=A');
  const app = await mountBotApp(scope, { hosted: true });
  const row = (name: string) => [...app.container.querySelectorAll<HTMLElement>('[aria-label="Chats"] .lab-bot-row')]
    .find(item => item.querySelector('.lab-bot-name')?.textContent === name);
  try {
    await until(() => expect(app.workspace().window?.id).toBe('A'));
    await app.switchMode('bot');
    await act(async () => app.button('A1').click());
    await act(async () => app.emitDrafts({ snapshot: true, drafts: [{ ...ref('A1'), text: 'On screen', revision: 5 }, { ...ref('A2'), text: 'Ask about the release', revision: 6 }] }));
    await until(() => expect(row('A2')?.querySelector('.lab-bot-draft')?.textContent).toBe('DraftAsk about the release'));
    expect(row('A1')?.querySelector('.lab-bot-draft')).toBeNull();
    // Cleared elsewhere, the row goes back to its reply.
    await act(async () => app.emitDrafts({ drafts: [{ ...ref('A2'), text: '', revision: 7 }] }));
    await until(() => expect(row('A2')?.querySelector('.lab-bot-draft')).toBeNull());
  } finally { await app.close(); }
});
