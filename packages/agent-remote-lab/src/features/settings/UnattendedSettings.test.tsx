import { act } from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { ChainAction, ChainView } from '@orchardworks/agent-remote-protocol';
import { render } from '../../test/setup.js';
import { UnattendedSettings } from './UnattendedSettings.js';

const bot = 'b_' + '1'.repeat(32);
const view = (unattended: Partial<NonNullable<ChainView['unattended']>> = {}): ChainView => ({ chains: [], paused: [], thresholds: {}, names: { [bot]: 'Chief' },
  unattended: { settings: {}, timeZone: 'UTC', day: '2026-11-30', today: { usd: 0, bots: {} }, month: { usd: 0, bots: {} }, limits: [], tripped: [], unpriced: [], ...unattended } });
const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
const click = (element: Element | null | undefined) => act(async () => { (element as HTMLElement).click(); });
const type = (input: HTMLInputElement, value: string) => act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value); input.dispatchEvent(new Event('input', { bubbles: true })); });
function setup(initial: ChainView) {
  let current = initial; const acted: ChainAction[] = [];
  const client = { list: vi.fn(async () => current), act: vi.fn(async (action: ChainAction) => { acted.push(action); }) };
  return { client, acted, set: (next: ChainView) => { current = next; } };
}
const field = (container: Element, label: string) => { const named = [...container.querySelectorAll('label')].find(item => item.textContent!.startsWith(label))!; return container.querySelector(`[id="${named.htmlFor}"]`) as HTMLInputElement; };

describe('the unattended work settings', () => {
  it('pauses everything with one switch and shows how the work is going: usage by bot in ≈ $, the provider windows that stand, and the cap reached with a way to allow more', async () => {
    const s = setup(view({ today: { usd: 6.5, bots: { [bot]: { usd: 6.5, tokens: 1_200_000, turns: 4, runs: 3 } } }, month: { usd: 20, bots: { [bot]: { usd: 20, tokens: 5_000_000, turns: 20, runs: 12 } } },
      tripped: [{ scope: 'account', period: 'day' }], limits: [{ provider: 'mac/claude' }], settings: { budget: { perDay: 5 } } }));
    const container = await render(<UnattendedSettings baseUrl="/" client={s.client} />);
    await flush();
    const text = container.textContent!;
    const stats = [...container.querySelectorAll('.orchard-stat')].map(item => item.textContent);
    expect(stats).toHaveLength(2);
    expect(stats[0]).toContain('≈ $6.50');
    expect(stats[0]).toContain('3 runs');
    const today = container.querySelector('table[aria-label="Today"]')!;
    expect([...today.querySelectorAll('tbody .orchard-table-value')].map(cell => cell.textContent)).toEqual(['Chief', '≈ $6.50', '1,200,000', '3 runs']);
    expect(text).toContain('Limit reached: all bots, today');
    expect(text).toContain('claude: waiting (reset time unknown)');
    await click([...container.querySelectorAll('button')].find(item => item.textContent === 'Allow $5 more today'));
    await click(container.querySelector('[role="switch"], input[type="checkbox"]'));
    expect(s.acted).toEqual([{ action: 'set_unattended', patch: { allowMoreToday: 5 } }, { action: 'set_unattended', patch: { paused: true } }]);
  });
  it('saves the caps it was given and clears them when every field is empty', async () => {
    const s = setup(view({ settings: { budget: { perDay: 5, perMonth: 50 } } }));
    const container = await render(<UnattendedSettings baseUrl="/" client={s.client} />);
    await flush();
    const budget = container.querySelector('form[aria-label="Budget"]')!;
    expect((field(budget, 'Per day') ).value).toBe('5');
    await type(field(budget, 'Per month'), '80'); await type(field(budget, 'Runs a day'), '20');
    await click([...budget.querySelectorAll('button')].find(item => item.textContent === 'Save'));
    await type(field(budget, 'Per day'), ''); await type(field(budget, 'Per month'), ''); await type(field(budget, 'Runs a day'), '');
    await click([...budget.querySelectorAll('button')].find(item => item.textContent === 'Save'));
    expect(s.acted).toEqual([{ action: 'set_unattended', patch: { budget: { perDay: 5, perMonth: 80, runsPerDay: 20 } } }, { action: 'set_unattended', patch: { budget: null } }]);
  });
  it('adds a model\'s rates and removes them, flags the models priced by default, and changes the time zone and the days away', async () => {
    const s = setup(view({ unpriced: ['my-local-model'], settings: { prices: { 'old-model': { input: 1, cacheWrite: 1, cacheRead: 0.1, output: 5 } } } }));
    const container = await render(<UnattendedSettings baseUrl="/" client={s.client} />);
    await flush();
    expect(container.textContent).toContain('No price for: my-local-model');
    const prices = container.querySelector('section[aria-label^="Prices"]')!;
    expect([...prices.querySelectorAll('tbody td')].map(cell => cell.querySelector('.orchard-table-value')?.textContent ?? cell.textContent)).toEqual(['old-model', '$1', '$1', '$0.1', '$5', 'Delete']);
    await click(prices.querySelector('button[aria-label="Remove old-model"]'));
    await type(field(prices, 'Model id'), 'my-local-model');
    for (const [label, value] of [['Input', '1'], ['Cache write', '1.25'], ['Cache read', '0.1'], ['Output', '5']] as const) await type(field(prices, label), value);
    await click([...prices.querySelectorAll('button')].find(item => item.textContent === 'Add price'));
    await type(field(container, 'Time zone'), 'Asia/Tokyo'); await type(field(container, 'Pause after days'), '30');
    await click([...container.querySelectorAll('form[aria-label="Time zone and absence"] button')].find(item => item.textContent === 'Save'));
    expect(s.acted).toEqual([{ action: 'set_unattended', patch: { prices: { 'old-model': null } } }, { action: 'set_unattended', patch: { prices: { 'my-local-model': { input: 1, cacheWrite: 1.25, cacheRead: 0.1, output: 5 } } } },
      { action: 'set_unattended', patch: { timeZone: 'Asia/Tokyo', absenceDays: 30 } }]);
  });
  it('counts one run in the singular, in English', async () => {
    const s = setup(view({ today: { usd: 1, bots: { [bot]: { usd: 1, tokens: 10, turns: 1, runs: 1 } } } }));
    const container = await render(<UnattendedSettings baseUrl="/" client={s.client} />);
    await flush();
    expect(container.querySelector('table[aria-label="Today"] tbody')!.textContent).toContain('1 run');
    expect(container.querySelector('table[aria-label="Today"] tbody')!.textContent).not.toContain('1 runs');
  });
  it('says so when it cannot load', async () => {
    const container = await render(<UnattendedSettings baseUrl="/" client={{ list: async () => { throw new Error('x'); }, act: async () => {} }} />);
    await flush();
    expect(container.querySelector('[role="alert"]')!.textContent).toBe('That did not work. Try again.');
  });
});

describe('the model for background work', () => {
  // The same fixture the protocol checks: a Codex row with a priced choice and a provider whose models have no price.
  const fixture = JSON.parse(readFileSync(resolve(process.cwd(), '../agent-remote-protocol/src/fixtures/background-model.v1.json'), 'utf8'));
  const section = (container: Element) => container.querySelector('section[aria-label="Model for background work"]')!;
  const select = (container: Element, provider: string) => container.querySelector<HTMLSelectElement>(`[data-provider="${provider}"] select`)!;

  it('shows one row per provider with Automatic first and each model with the cost of a reference run, and says what automatic picks', async () => {
    const s = setup(view({ backgroundModels: fixture.choices }));
    const container = await render(<UnattendedSettings baseUrl="/" client={s.client} />);
    await flush();
    expect([...section(container).querySelectorAll('[data-provider] strong')].map(item => item.textContent)).toEqual(['Codex', 'pi']);
    expect([...select(container, 'codex').options].map(option => option.textContent)).toEqual(['Automatic (cheapest priced)', 'gpt-5 · ≈ $0.045', 'gpt-5-mini · ≈ $0.007', 'mystery-model · no price']);
    expect(select(container, 'codex').value).toBe('');
    expect(section(container).querySelector('[data-provider="codex"]')!.textContent).toContain('Automatic now picks gpt-5-mini.');
  });

  it('saves a choice for one provider and clears it with Automatic', async () => {
    const s = setup(view({ backgroundModels: fixture.choices }));
    const container = await render(<UnattendedSettings baseUrl="/" client={s.client} />);
    await flush();
    const pick = (value: string) => act(async () => { const element = select(container, 'codex'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(element, value); element.dispatchEvent(new Event('change', { bubbles: true })); });
    s.set(view({ settings: { backgroundModels: { codex: 'gpt-5' } }, backgroundModels: fixture.choices }));
    await pick('gpt-5');
    await flush();
    expect(select(container, 'codex').value).toBe('gpt-5');
    await pick('');
    expect(s.acted).toEqual([{ action: 'set_unattended', patch: { backgroundModels: { codex: 'gpt-5' } } }, { action: 'set_unattended', patch: { backgroundModels: { codex: null } } }]);
  });

  it('warns that no priced light model exists for a provider and what runs instead, only for that provider', async () => {
    const s = setup(view({ backgroundModels: fixture.choices }));
    const container = await render(<UnattendedSettings baseUrl="/" client={s.client} />);
    await flush();
    expect(section(container).querySelector('[data-provider="pi"]')!.textContent).toContain('No priced light model for pi. Triage skips this check. Reviews and event routines use the assistant\'s own model. Add a price or choose a model.');
    expect(section(container).querySelector('[data-provider="codex"] [role="alert"], [data-provider="codex"] .orchard-notice')).toBeNull();
  });

  it('keeps a saved choice the Host no longer lists visible and flagged, and uses it as given while the list is unknown', async () => {
    const gone = { ...fixture.choices.codex, resolved: { model: 'gpt-5-mini', source: 'automatic', flags: ['account model not listed'] } };
    const s = setup(view({ settings: { backgroundModels: { codex: 'gpt-5-retired' } }, backgroundModels: { codex: gone } }));
    const container = await render(<UnattendedSettings baseUrl="/" client={s.client} />);
    await flush();
    expect(select(container, 'codex').value).toBe('gpt-5-retired');
    expect(section(container).textContent).toContain('Your choice gpt-5-retired is no longer listed for Codex; the next rule applies until you choose again.');
  });

  it('says so when no provider is known yet', async () => {
    const s = setup(view({ backgroundModels: {} }));
    const container = await render(<UnattendedSettings baseUrl="/" client={s.client} />);
    await flush();
    expect(section(container).textContent).toContain('No assistant of this account has a provider yet.');
  });
});
