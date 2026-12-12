// @vitest-environment jsdom
import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { AgentTimelineItem, ProjectedTimelineEntry } from '@orchardworks/agent-remote-protocol';

import { render, rerender } from '../../test/setup.js';
import { ItemDetailContext, type ItemDetailReader } from '../ItemDetail.js';
import { ReasoningItem } from './ReasoningItem.js';
import { ToolCallItem } from './ToolCallItem.js';

const withoutOutput: Extract<AgentTimelineItem, { type: 'tool_call' }> = {
  type: 'tool_call', callId: 'c1', name: 'Bash', status: 'completed', error: null, detail: { type: 'shell', command: 'pnpm test' },
};
const whole: Extract<AgentTimelineItem, { type: 'tool_call' }> = { ...withoutOutput, result: { content: [{ type: 'text', text: 'Tests 971 passed' }], exitCode: 0 } };
const row = (item: AgentTimelineItem, detail?: 'host'): ProjectedTimelineEntry => ({
  providerId: 'p', itemKey: 'c1', item, timestamp: '2026-09-02T00:00:00.000Z', seqStart: 1, seqEnd: 1, sourceSeqRanges: [], collapsed: [], resources: [], ...(detail ? { detail } : {}),
});
const open = (container: HTMLElement) => act(async () => container.querySelector<HTMLButtonElement>('.agent-tool-toggle, .agent-reasoning-toggle')!.click());
const withReader = (read: ItemDetailReader, children: React.ReactNode) => <ItemDetailContext.Provider value={read}>{children}</ItemDetailContext.Provider>;

describe('a step whose detail stays on the computer', () => {
  it('shows its name and status as any step, and asks nothing until it is opened', async () => {
    const read = vi.fn<ItemDetailReader>(() => new Promise(() => undefined));
    const container = await render(withReader(read, <ToolCallItem item={withoutOutput} entry={row(withoutOutput, 'host')} />));
    expect(container.querySelector('.agent-tool-toggle')?.textContent).toContain('Bash');
    expect(container.querySelector('.agent-state-label')?.textContent).toBe('Completed');
    expect(container.querySelector('.agent-tool-summary')?.textContent).toBe('pnpm test');
    expect(read).not.toHaveBeenCalled();
  });

  it('says Loading details while it asks once, then shows the output when the row is filled', async () => {
    let answer!: (value: { onHost: string[] }) => void;
    const read = vi.fn<ItemDetailReader>(() => new Promise(resolve => { answer = resolve; }));
    const container = await render(withReader(read, <ToolCallItem item={withoutOutput} entry={row(withoutOutput, 'host')} />));
    await open(container);
    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith(['c1']);
    expect(container.querySelector('.agent-tool-details')?.textContent).toContain('Loading details…');
    await rerender(container, withReader(read, <ToolCallItem item={whole} entry={row(whole)} />));
    expect(read).toHaveBeenCalledTimes(1);
    expect(container.querySelector('.agent-tool-details')?.textContent).toContain('Tests 971 passed');
    expect(container.querySelector('.agent-detail-note')).toBeNull();
    await act(async () => answer({ onHost: [] }));
  });

  it('says the details are on the computer when the answer keeps the key there, and asks again at the next opening', async () => {
    const read = vi.fn<ItemDetailReader>(async () => ({ onHost: ['c1'] }));
    const container = await render(withReader(read, <ToolCallItem item={withoutOutput} entry={row(withoutOutput, 'host')} />));
    await open(container);
    expect(container.querySelector('.agent-tool-details')?.textContent).toContain('Details are on the computer');
    expect(container.querySelector('.agent-tool-details')?.textContent).not.toContain('Loading');
    await open(container);
    await open(container);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('does not ask again when the host hands a new reader while the step stays open', async () => {
    const first = vi.fn<ItemDetailReader>(() => new Promise(() => undefined));
    const second = vi.fn<ItemDetailReader>(() => new Promise(() => undefined));
    const entry = row(withoutOutput, 'host');
    const container = await render(withReader(first, <ToolCallItem item={withoutOutput} entry={entry} />));
    await open(container);
    await rerender(container, withReader(second, <ToolCallItem item={withoutOutput} entry={entry} />));
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).not.toHaveBeenCalled();
  });

  it('says the details are on the computer when the question fails', async () => {
    const read = vi.fn<ItemDetailReader>(async () => { throw new Error('not connected'); });
    const container = await render(withReader(read, <ToolCallItem item={withoutOutput} entry={row(withoutOutput, 'host')} />));
    await open(container);
    expect(container.querySelector('.agent-tool-details')?.textContent).toContain('Details are on the computer');
  });

  it('does not ask for a step that has its detail', async () => {
    const read = vi.fn<ItemDetailReader>(async () => ({ onHost: [] }));
    const container = await render(withReader(read, <ToolCallItem item={whole} entry={row(whole)} />));
    await open(container);
    expect(read).not.toHaveBeenCalled();
  });

  it('opens reasoning without text the same way and shows its text once filled', async () => {
    const empty: Extract<AgentTimelineItem, { type: 'reasoning' }> = { type: 'reasoning', text: '' };
    const read = vi.fn<ItemDetailReader>(() => new Promise(() => undefined));
    const container = await render(withReader(read, <ReasoningItem item={empty} entry={row(empty, 'host')} />));
    expect(container.querySelector('.agent-content-preview')?.textContent ?? '').toBe('');
    await open(container);
    expect(read).toHaveBeenCalledWith(['c1']);
    expect(container.querySelector('.agent-reasoning-details')?.textContent).toContain('Loading details…');
    const filled: Extract<AgentTimelineItem, { type: 'reasoning' }> = { type: 'reasoning', text: 'Weighing the options' };
    await rerender(container, withReader(read, <ReasoningItem item={filled} entry={row(filled)} />));
    expect(container.querySelector('.agent-reasoning-details')?.textContent).toContain('Weighing the options');
  });
});
