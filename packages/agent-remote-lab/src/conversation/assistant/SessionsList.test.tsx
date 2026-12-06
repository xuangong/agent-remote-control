import { act } from 'react';
import { expect, it } from 'vitest';
import { render } from '../../test/setup.js';
import { SessionsList } from './SessionsList.js';

it('lists the subagents that need you, work or ended within half an hour, newest first, and the older ones behind a searchable Earlier', async () => {
  const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  const child = (id: string, status: 'running' | 'waiting' | 'closed', minutes: number) => ({ nativeSessionId: id, title: id, status, observation: 'live' as const, createdAt: minutesAgo(minutes + 5), updatedAt: minutesAgo(minutes) });
  const container = await render(<SessionsList sessions={{ subagents: [child('old audit', 'closed', 300), child('background tests', 'running', 2), child('just ended', 'closed', 1),
    child('asks first', 'waiting', 40), child('older docs', 'closed', 31)] }} />);
  const titles = (root: ParentNode) => [...root.querySelectorAll(':scope > .lab-details-rows .ui-list-row-title, :scope > ul .ui-list-row-title')].map(title => title.textContent);
  const list = container.querySelector('.lab-details-earlier')!.parentElement!;
  expect(titles(list)).toEqual(['just ended', 'background tests', 'asks first']);
  const earlier = container.querySelector<HTMLButtonElement>('.lab-details-earlier .orchard-disclosure-button')!;
  expect(earlier.textContent).toBe('Earlier 2');
  await act(async () => earlier.click());
  const older = () => [...container.querySelectorAll('.lab-details-earlier .ui-list-row-title')].map(title => title.textContent);
  expect(older()).toEqual(['older docs', 'old audit']);
  const search = container.querySelector<HTMLInputElement>('.lab-details-earlier input[type="search"]')!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'audit'); search.dispatchEvent(new Event('input', { bubbles: true })); });
  expect(older()).toEqual(['old audit']);
});
