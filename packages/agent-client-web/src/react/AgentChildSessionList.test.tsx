// @vitest-environment jsdom
import { act } from 'react';
import { expect, it } from 'vitest';
import type { AgentChildSession } from '@orchardworks/agent-remote-protocol';
import { render, rerender } from '../test/setup.js';
import { AgentChildSessionList } from './AgentChildSessionList.js';
/** Shortly after the children of the older cases were created, so all of them are recent. */
const soon = Date.parse('2026-09-16T00:10:00Z');
const child = (id: string, status: AgentChildSession['status'] = 'idle'): AgentChildSession => ({ nativeSessionId: id, title: `/root/${id}`, createdAt: '2026-09-16T00:00:00Z', status, observation: 'live' });

it('expands nested subagents and opens their identity without changing the parent disclosure', async () => {
  const opened: string[] = [];
  const children = [child('review')];
  const childrenFor = (id: string) => id === 'review' ? [child('evidence', 'running'), { ...child('history'), observation: 'saved_history' as const }] : [];
  const container = await render(<AgentChildSessionList now={soon} children={children} childrenFor={childrenFor} collapsible onOpenChildSession={item => { opened.push(item.nativeSessionId); }} />);
  const outer = container.querySelector('details')!;
  expect(outer.open).toBe(false);
  expect(outer.querySelector('summary')?.textContent).toContain('1 working');
  await act(async () => outer.querySelector('summary')!.click());
  const toggle = container.querySelector<HTMLButtonElement>('[aria-label="Expand subagents of /root/review"]')!;
  expect(toggle).not.toBeNull();
  expect(container.querySelector('[data-child-session-id="evidence"]')).toBeNull();
  await act(async () => toggle.click());
  const nested = container.querySelector<HTMLButtonElement>('[data-child-session-id="evidence"]')!;
  expect(nested.textContent).toContain('Working');
  expect(nested.closest('ul')?.parentElement?.getAttribute('data-child-branch')).toBe('review');
  expect(container.textContent).toContain('Saved history');
  await act(async () => nested.click());
  expect(opened).toEqual(['evidence']);
  await rerender(container, <AgentChildSessionList now={soon} children={children} childrenFor={id => childrenFor(id).map(item => ({ ...item, status: 'idle' }))} collapsible />);
  expect(outer.open).toBe(true);
  expect(container.querySelector('[data-child-session-id="evidence"]')).not.toBeNull();
  expect(outer.querySelector('summary')?.textContent).not.toContain('working');
});

it('bounds cycles in recorded relationships', async () => {
  const container = await render(<AgentChildSessionList now={soon} children={[child('review')]} childrenFor={() => [child('review')]} />);
  expect(container.querySelectorAll('[data-child-session-id]')).toHaveLength(1);
  expect(container.querySelector('[aria-label="Expand subagents of /root/review"]')).toBeNull();
});

it('shows recorded descendants when runtime metadata is unavailable', async () => {
  const container = await render(<AgentChildSessionList now={soon} children={[child('review')]} childrenFor={id => id === 'review' ? [{ nativeSessionId: 'recorded', title: '/root/review/recorded' }] : []} />);
  await act(async () => container.querySelector<HTMLButtonElement>('.agent-child-toggle')!.click());
  expect(container.querySelector('[data-child-session-id="recorded"]')?.textContent).toContain('Status unavailable');
  expect(container.querySelector('[data-child-session-id="recorded"]')?.textContent).not.toContain('Ready');
});

it('shows children that need you, work or ended within half an hour, newest activity first, and the rest behind Earlier, searchable by title', async () => {
  const now = Date.parse('2026-12-06T10:00:00Z'), at = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
  const item = (id: string, status: AgentChildSession['status'], minutes: number): AgentChildSession => ({ ...child(id, status), title: id, updatedAt: at(minutes) });
  const children = [item('old review', 'closed', 120), item('background build', 'running', 1), item('asks a question', 'waiting', 20),
    item('just finished', 'closed', 5), item('older fix', 'closed', 45), item('failed long ago', 'failed', 300)];
  const container = await render(<AgentChildSessionList children={children} collapsible now={now} />);
  const summary = container.querySelector('summary')!;
  expect(summary.textContent).toContain('1 working');
  expect(summary.textContent).toContain('1 need you');
  expect(summary.textContent).toContain('1 ended recently');
  expect(summary.textContent).not.toMatch(/\b6\b/);
  await act(async () => summary.click());
  const top = container.querySelector('details > ul')!;
  expect([...top.querySelectorAll('[data-child-session-id]')].map(row => row.getAttribute('data-child-session-id'))).toEqual(['background build', 'just finished', 'asks a question']);
  const earlier = container.querySelector<HTMLButtonElement>('.agent-child-earlier .orchard-disclosure-button')!;
  expect(earlier.textContent).toBe('Earlier 3');
  expect(earlier.getAttribute('aria-expanded')).toBe('false');
  await act(async () => earlier.click());
  const rows = () => [...container.querySelectorAll('.agent-child-earlier [data-child-session-id]')].map(row => row.getAttribute('data-child-session-id'));
  expect(rows()).toEqual(['older fix', 'old review', 'failed long ago']);
  const search = container.querySelector<HTMLInputElement>('.agent-child-earlier input[type="search"]')!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'REVIEW'); search.dispatchEvent(new Event('input', { bubbles: true })); });
  expect(rows()).toEqual(['old review']);
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'nothing'); search.dispatchEvent(new Event('input', { bubbles: true })); });
  expect(container.querySelector('.agent-child-earlier [role="status"]')?.textContent).toBe('No title matches.');
});

it('says none works now when every child ended long ago', async () => {
  const now = Date.parse('2026-12-06T10:00:00Z');
  const container = await render(<AgentChildSessionList children={[{ ...child('a', 'closed'), updatedAt: '2026-12-05T10:00:00Z' }]} collapsible now={now} />);
  expect(container.querySelector('summary')?.textContent).toContain('None working now');
  expect(container.querySelector('details > ul')).toBeNull();
});
