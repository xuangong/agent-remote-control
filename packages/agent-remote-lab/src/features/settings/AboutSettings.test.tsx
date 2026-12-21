import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { ChainAction, ChainView } from '@orchardworks/agent-remote-protocol';
import { render } from '../../test/setup.js';
import { AboutSettings } from './AboutSettings.js';

const view = (about: Array<{ id: string; text: string; by?: string }>, timeZone?: string): ChainView => ({ chains: [], paused: [], thresholds: {}, names: {},
  library: { about: about.map(fact => ({ ...fact, at: 1 })), skills: [], ...(timeZone ? { timeZone } : {}) } });
const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
const click = (element: Element | null | undefined) => act(async () => { (element as HTMLElement).click(); });
const type = (input: HTMLInputElement, value: string) => act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value); input.dispatchEvent(new Event('input', { bubbles: true })); });
const blur = (input: HTMLInputElement) => act(async () => { input.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });
function setup(initial: ChainView) {
  let current = initial; const acted: ChainAction[] = [];
  return { acted, client: { list: vi.fn(async () => current), act: vi.fn(async (action: ChainAction) => { acted.push(action); }) }, set: (next: ChainView) => { current = next; } };
}

describe('Settings > About you', () => {
  it('shows each fact with the bot that added it and the time zone every bot reads', async () => {
    const s = setup(view([{ id: 'f00000001', text: 'Prefers short answers.', by: 'Chief' }, { id: 'f00000002', text: 'Name: Xian.' }], 'Europe/Berlin'));
    const container = await render(<AboutSettings baseUrl="/" client={s.client} />);
    await flush();
    expect([...container.querySelectorAll('li input')].map(input => (input as HTMLInputElement).value)).toEqual(['Prefers short answers.', 'Name: Xian.']);
    expect(container.textContent).toContain('Added by Chief');
    expect(container.textContent).toContain('Time zone: Europe/Berlin');
  });

  it('shares only the selected review proposal as a new person-authored fact', async () => {
    const initial = view([{ id: 'f00000001', text: 'Use a map.', by: 'Map' }, { id: 'f00000002', text: 'Use metric.', by: 'Map' }]);
    for (const fact of initial.library!.about) fact.via = 'review';
    const s = setup(initial);
    const container = await render(<AboutSettings baseUrl="/" client={s.client} />);
    await flush();
    expect(container.textContent).toContain('Map · Older entry · Verify scope before sharing');
    expect(container.querySelectorAll('li input[readonly]')).toHaveLength(2);
    await click([...container.querySelectorAll('li button')].filter(button => button.textContent === 'Share with all assistants')[1]);
    expect(s.acted).toEqual([{ action: 'about_set', version: 0, about: [{ id: 'f00000001', text: 'Use a map.' }, { text: 'Use metric.' }] }]);
  });

  it('shows the before and after, and sends only an explicit decision, the proposal ID and the displayed version', async () => {
    const initial = view([{ id: 'f00000001', text: 'Use metric.' }]);
    const base = { id: 'p' + '1'.repeat(32), botId: 'b_' + '1'.repeat(32), by: 'Map', at: 2 };
    const target = { id: 'f00000001', text: 'Use metric.', tier: 'profile' as const };
    initial.library!.aboutVersion = 7;
    initial.library!.aboutProposals = [
      { ...base, op: 'replace', target, tier: 'note', days: 3, text: 'Use miles.' },
      { ...base, op: 'remove', id: 'p' + '2'.repeat(32), target },
    ];
    const s = setup(initial);
    const container = await render(<AboutSettings baseUrl="/" client={s.client} />);
    await flush();
    expect(container.textContent).toContain('Standing instructions · Use metric.');
    expect(container.textContent).toContain('Note for 3 days · Use miles.');
    expect(s.acted).toEqual([]);
    await click([...container.querySelectorAll('li button')].find(button => button.textContent === 'Replace for all assistants'));
    await click([...container.querySelectorAll('li button')].filter(button => button.textContent === 'Dismiss')[1]);
    expect(s.acted).toEqual([
      { action: 'about_decide', proposal: base.id, decision: 'approve', version: 7 },
      { action: 'about_decide', proposal: 'p' + '2'.repeat(32), decision: 'dismiss', version: 7 },
    ]);
  });

  it('adds, edits and removes a fact by sending the whole list, keeping the ids of the others', async () => {
    const s = setup(view([{ id: 'f00000001', text: 'Prefers short answers.', by: 'Chief' }]));
    const container = await render(<AboutSettings baseUrl="/" client={s.client} />);
    await flush();
    await type(container.querySelector('form input') as HTMLInputElement, 'Replies in Chinese.');
    await click([...container.querySelectorAll('form button')].find(button => button.textContent === 'Add'));
    await type(container.querySelector('li input') as HTMLInputElement, 'Prefers one-line answers.');
    await blur(container.querySelector('li input') as HTMLInputElement);
    await click([...container.querySelectorAll('li button')].find(button => button.textContent === 'Remove'));
    expect(s.acted).toEqual([
      { action: 'about_set', version: 0, about: [{ id: 'f00000001', text: 'Prefers short answers.' }, { text: 'Replies in Chinese.' }] },
      { action: 'about_set', version: 0, about: [{ id: 'f00000001', text: 'Prefers one-line answers.' }] },
      { action: 'about_set', version: 0, about: [] },
    ]);
  });

  it('folds the log and the notes below the profile, newest note first, and removes one by its id', async () => {
    const initial = view([{ id: 'f00000001', text: 'Prefers short answers.' }]);
    initial.library!.aboutShelf = { log: [{ id: 'f00000003', text: 'Moved to Berlin in 2025.', at: Date.UTC(2026, 0, 2) }], notes: [{ id: 'f00000004', text: 'Travels this week.', at: 1, expiresAt: Date.UTC(2026, 11, 12), by: 'Chief' }] };
    const s = setup(initial);
    const container = await render(<AboutSettings baseUrl="/" client={s.client} />);
    await flush();
    expect(container.textContent).toContain('Log and notes (2)');
    expect(container.textContent).not.toContain('Travels this week.');
    await click([...container.querySelectorAll('button')].find(button => button.textContent?.includes('Log and notes')));
    const rows = [...container.querySelectorAll('.orchard-disclosure-body li')];
    expect(rows.map(row => row.textContent)).toEqual([expect.stringContaining('Travels this week.'), expect.stringContaining('Moved to Berlin in 2025.')]);
    expect(rows[0]!.textContent).toContain('Added by Chief');
    await click([...rows[1]!.querySelectorAll('button')].find(button => button.textContent === 'Remove'));
    expect(s.acted).toEqual([{ action: 'about_forget', version: 0, fact: 'f00000003' }]);
  });

  it('says when the time zone is not set, and when nothing is known yet', async () => {
    const container = await render(<AboutSettings baseUrl="/" client={setup(view([])).client} />);
    await flush();
    expect(container.textContent).toContain('Time zone: not set');
    expect(container.textContent).toContain('Nothing yet.');
  });
});
