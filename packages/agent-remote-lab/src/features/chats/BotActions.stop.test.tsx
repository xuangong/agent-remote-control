import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { WindowGroup } from '@orchardworks/agent-remote-protocol';
import { render } from '../../test/setup.js';
import { useBotActions } from './BotActions.js';
import type { BotRow } from '../../kernel/bot-roster.js';
import type { MenuEntry } from '../../ui/Menu.js';

// Stop everything from a bot's header menu (coordination gaps design 1): a confirm sheet, an optional "with staff", and a line saying what stopped.
const chief = 'b_' + '1'.repeat(32), tracker = 'b_' + '2'.repeat(32);
const groups = [{ window: { id: 'g', title: 'Release', revision: 1, views: [] }, bots: { rank: 'm', members: { v1: { botId: chief, name: 'Chief' }, v2: { botId: tracker, name: 'Tracker', chief } } } }] as unknown as WindowGroup[];
const row = { groupId: 'g', viewId: 'v1', name: 'Chief', details: { botId: chief, name: 'Chief' } } as unknown as BotRow;
const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });

function Harness({ chains, expose }: { chains: { act: ReturnType<typeof vi.fn> }; expose(entries: MenuEntry[]): void }) {
  const actions = useBotActions({ scope: '/', workspace: { groups, readGroup: () => groups[0], operateGroup: async () => {} } as never, onSelect: () => {}, onError: () => {}, chains: chains as never });
  expose(actions.cardActions(row, 'Release'));
  return <>{actions.sheets}{actions.notice}</>;
}

describe('Stop everything in a bot\'s menu', () => {
  it('asks first, may include the staff, then stops through the Relay and says what stopped', async () => {
    const chains = { act: vi.fn(async () => ({ bots: [{ turns: 1, subSessions: 2, runs: 0, messages: 3 }, { turns: 1, subSessions: 0, runs: 1, messages: 0 }] })) };
    let entries: MenuEntry[] = [];
    const container = await render(<Harness chains={chains} expose={next => { entries = next; }} />);
    const item = entries.find(entry => 'label' in entry && entry.label === 'Stop everything…') as Extract<MenuEntry, { onSelect: () => void }>;
    expect(item).toMatchObject({ destructive: true });
    await act(async () => item.onSelect());
    await flush();
    const sheet = document.body;
    expect(sheet.textContent).toContain('Stop everything Chief runs?');
    const staff = [...sheet.querySelectorAll<HTMLElement>('[role="switch"]')].find(toggle => toggle.textContent?.includes('Also stop its staff (1)'))!;
    expect(staff.getAttribute('aria-checked')).toBe('false');
    await act(async () => { staff.click(); });
    await act(async () => { ([...sheet.querySelectorAll('button')].find(button => button.textContent === 'Stop everything') as HTMLButtonElement).click(); });
    await flush();
    expect(chains.act).toHaveBeenCalledWith({ action: 'stop_all', botId: chief, staff: true });
    expect(container.textContent).toContain('Stopped: 2 turns, 2 sub-sessions, 1 routine runs; 3 messages withdrawn.');
  });

  it('offers no staff choice for a bot without staff, and sends none', async () => {
    const chains = { act: vi.fn(async () => ({ bots: [] })) };
    const lone = { ...row, details: { botId: tracker, name: 'Tracker' }, name: 'Tracker' } as unknown as BotRow;
    let entries: MenuEntry[] = [];
    function Lone() { const actions = useBotActions({ scope: '/', workspace: { groups, readGroup: () => groups[0], operateGroup: async () => {} } as never, onSelect: () => {}, onError: () => {}, chains: chains as never }); entries = actions.cardActions(lone, 'Release'); return <>{actions.sheets}</>; }
    await render(<Lone />);
    await act(async () => (entries.find(entry => 'label' in entry && entry.label === 'Stop everything…') as Extract<MenuEntry, { onSelect: () => void }>).onSelect());
    await flush();
    expect(document.body.textContent).not.toContain('Also stop its staff');
    await act(async () => { ([...document.body.querySelectorAll('button')].find(button => button.textContent === 'Stop everything') as HTMLButtonElement).click(); });
    expect(chains.act).toHaveBeenCalledWith({ action: 'stop_all', botId: tracker });
  });
});
