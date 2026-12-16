import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { ChainAction, ChainView } from '@orchardworks/agent-remote-protocol';
import { render } from '../../test/setup.js';
import { StyleSettings } from './StyleSettings.js';

const view = (style?: string): ChainView => ({ chains: [], paused: [], thresholds: {}, names: {}, library: { about: [], skills: [], ...(style ? { style } : {}) } });
const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
const click = (element: Element | null | undefined) => act(async () => { (element as HTMLElement).click(); });
const type = (input: HTMLTextAreaElement, value: string) => act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, value); input.dispatchEvent(new Event('input', { bubbles: true })); });
const button = (container: Element, name: string) => [...container.querySelectorAll('button')].find(item => item.textContent === name) as HTMLButtonElement | undefined;
function setup(initial: ChainView) {
  const acted: ChainAction[] = [];
  return { acted, client: { list: vi.fn(async () => initial), act: vi.fn(async (action: ChainAction) => { acted.push(action); }) } };
}

describe('Settings > Style', () => {
  it('shows the saved style with its length, and saves only a changed text', async () => {
    const s = setup(view('Answer briefly.'));
    const container = await render(<StyleSettings baseUrl="/" client={s.client} />);
    await flush();
    const field = container.querySelector('textarea') as HTMLTextAreaElement;
    expect(field.value).toBe('Answer briefly.');
    expect(container.textContent).toContain('15 / 600');
    expect(button(container, 'Save style')?.disabled ?? true).toBe(true);
    await type(field, '  Answer briefly, in Chinese.  ');
    await click(button(container, 'Save style'));
    expect(s.acted).toEqual([{ action: 'style_set', style: 'Answer briefly, in Chinese.' }]);
  });

  it('clears the style when the text is emptied, and never enables Save over the limit', async () => {
    const s = setup(view('Answer briefly.'));
    const container = await render(<StyleSettings baseUrl="/" client={s.client} />);
    await flush();
    const field = container.querySelector('textarea') as HTMLTextAreaElement;
    await type(field, '');
    await click(button(container, 'Save style'));
    expect(s.acted).toEqual([{ action: 'style_set' }]);
    await type(field, 'x'.repeat(601));
    expect(button(container, 'Save style')?.disabled ?? true).toBe(true);
  });
});

it('lets the person enable Codex, grant an explicit exception and revoke it independently of style', async () => {
  const s = setup(view());
  const container = await render(<StyleSettings baseUrl="/" client={s.client} />);
  await flush();
  const switches = () => container.querySelectorAll('[role="switch"]');
  expect(switches()).toHaveLength(1);
  await click(switches()[0]);
  expect(switches()).toHaveLength(2);
  await click(switches()[1]);
  await click(switches()[1]);
  await click(switches()[0]);
  expect(s.acted).toEqual(['codex', 'codex-with-claude', 'codex', 'inherit'].map(policy => ({ action: 'launch_policy_set', policy })));
});
