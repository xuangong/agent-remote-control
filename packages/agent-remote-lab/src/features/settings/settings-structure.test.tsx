import { vi, expect, it, afterEach } from 'vitest';
import { HttpPreviewClient } from '@orchardworks/agent-client';
import type { ChainView } from '@orchardworks/agent-remote-protocol';
import { LocaleProvider } from '@orchardworks/agent-client-web/react';
import { bindAppearance, bindLanguage, bindMotion } from '@orchardworks/agent-client-web/browser';
import { render } from '../../test/setup.js';
import type { SettingsGroupId } from '../../kernel/destinations.js';
import { SettingsPage, type SettingsContext } from './SettingsPage.js';

// The structure every Settings page keeps, read from the rendered DOM: the page is a list of titled sections, each section one card
// whose children all start on the card inset, and every form control sits in a Field that names it.
const bot = 'b_' + '1'.repeat(32);
const chainView: ChainView = {
  chains: [], paused: [], thresholds: { tokens: 200_000 }, names: { [bot]: 'Chief of staff' },
  library: { about: [{ id: 'f00000001', text: 'Prefers short answers.', at: 1 }], skills: [{ name: 'release-notes', version: 2, description: 'Write release notes.', body: 'List pull requests.', files: [], at: 1,
    history: [{ version: 1, description: 'Write release notes.', body: 'List.', files: [], at: 1 }] }], timeZone: 'Asia/Shanghai' },
  unattended: { settings: { budget: { perDay: 5 }, timeZone: 'Asia/Shanghai', prices: { 'claude-haiku-4-5': { input: 1, cacheWrite: 1.25, cacheRead: 0.1, output: 5 } } }, timeZone: 'Asia/Shanghai', day: '2026-11-30',
    today: { usd: 5.4, bots: { [bot]: { usd: 5.4, tokens: 1_840_000, turns: 12, runs: 1 } } }, month: { usd: 22, bots: { [bot]: { usd: 22, tokens: 9_100_000, turns: 80, runs: 44 } } }, limits: [], tripped: [], unpriced: [] },
};
const chainClient = { list: async () => chainView, act: async () => undefined };
const notifications = { enabled: true, available: true, permission: 'granted' as const, requestFailed: false, request: vi.fn(), set: vi.fn(),
  push: { availability: 'unsupported' as const, status: 'off' as const, enable: vi.fn(), disable: vi.fn(), previews: true, setPreviews: vi.fn() } };
const context: SettingsContext = {
  facts: { account: true, notificationsAvailable: true }, account: { name: 'Xian', email: 'xian@example.com', ready: true, openSecurity: vi.fn(), signOut: vi.fn() }, baseUrl: 'http://localhost/', chainClient,
  notifications, openTrace: vi.fn(), openInspector: vi.fn(),
  computers: { hosts: [{ id: 'studio', name: 'Studio', online: true }], loaded: true, service: { hosts: async () => ({ hosts: [] }), pair: async () => { throw new Error('unused'); } },
    previewClient: new HttpPreviewClient('http://localhost/'), tunnelService: { status: async () => { throw new Error('unused'); }, start: async () => { throw new Error('unused'); }, stop: async () => { throw new Error('unused'); } }, openPreviewSource: () => undefined, onRevoked: () => undefined },
};
let choices: { appearance: ReturnType<typeof bindAppearance>; language: ReturnType<typeof bindLanguage>; motion: ReturnType<typeof bindMotion> };
vi.mock('../../kernel/device-choices.js', () => ({ deviceChoices: () => choices }));
afterEach(() => { localStorage.clear(); vi.unstubAllGlobals(); });

async function page(group: SettingsGroupId) {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }));
  choices = { appearance: bindAppearance(document, localStorage, window), language: bindLanguage(document, localStorage, window), motion: bindMotion(document, localStorage, window) };
  const container = await render(<LocaleProvider language={choices.language}><SettingsPage context={context} group={group} phone={false} onGroup={() => undefined} /></LocaleProvider>);
  // The lazy sections load their data.
  await vi.waitFor(() => { if (group === 'assistants') expect(container.querySelector('[aria-label="Budget"]')).not.toBeNull(); });
  return container;
}

/** The sections a page is made of: layouts only group sections, and a page head may stand above them. */
function sectionsOf(parent: Element): Element[] {
  return [...parent.children].filter(child => child.tagName !== 'HEADER').flatMap(child => child.matches('.lab-settings-layout') ? sectionsOf(child) : [child]);
}

function expectStructure(body: Element) {
  const sections = sectionsOf(body);
  expect(sections.length).toBeGreaterThan(0);
  for (const section of sections) expect(section.matches('section.lab-setting-section'), section.outerHTML.slice(0, 120)).toBe(true);
  for (const card of body.querySelectorAll('.lab-setting-card')) {
    for (const child of card.children) expect((child as HTMLElement).dataset.inset, child.outerHTML.slice(0, 120)).toBe('card');
  }
  for (const control of body.querySelectorAll<HTMLInputElement>('input, select, textarea')) {
    if (control.closest('[role="switch"]')) continue;
    expect(control.closest('.orchard-field, .orchard-copy-field, .orchard-checkbox'), control.outerHTML.slice(0, 120)).not.toBeNull();
    expect(control.labels?.length || control.getAttribute('aria-label'), control.outerHTML.slice(0, 120)).toBeTruthy();
  }
  expect(body.querySelectorAll('.lab-setting-legacy')).toHaveLength(0);
}

const groups: SettingsGroupId[] = ['general', 'assistants', 'computers', 'privacy', 'advanced', 'account'];
for (const group of groups) {
  it(`${group}: the body holds only sections, each card's children share the card inset and every control sits in a named Field`, async () => {
    expectStructure((await page(group)).querySelector('.lab-settings-body')!);
  });
}

for (const tab of ['overview', 'agents', 'connections', 'maintenance']) {
  it(`a computer page holds only sections too, on its ${tab} tab`, async () => {
    history.pushState(null, '', `/?computer=studio&computerTab=${tab}`);
    const container = await page('computers');
    expect(container.querySelector('.lab-host-page')?.getAttribute('data-tab')).toBe(tab);
    expectStructure(container.querySelector('.lab-settings-body')!);
  });
}

it('shows the price list as a table that collapses to cards, with the figures numeric', async () => {
  const container = await page('assistants');
  const table = container.querySelector('table[aria-label="Prices (USD per million tokens)"]')!;
  expect(table.closest('.orchard-table-wrap')?.getAttribute('data-collapse')).toBe('cards');
  expect([...table.querySelectorAll('th')].map(cell => cell.textContent)).toEqual(['Model id', 'Input', 'Cache write', 'Cache read', 'Output', 'Actions']);
  expect(table.querySelectorAll('tbody td[data-numeric]')).toHaveLength(4);
});
