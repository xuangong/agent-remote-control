// @vitest-environment jsdom
import { act, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { AgentInteractionRequest } from '@orchardworks/agent-remote-protocol';

import { render, rerender } from '../test/setup.js';
import { openReceipts, showChanges } from '../test/interactions.js';
import { InteractionPanel } from './InteractionPanel.js';
import type { QuestionDraft } from './interactions/QuestionCard.js';

const request: Extract<AgentInteractionRequest, { kind: 'question' }> = {
  kind: 'question', requestId: 'choose-runtime', questions: [
    { questionId: 'runtime', header: 'Choice', prompt: 'Choose a runtime', required: true, selection: 'single', options: [{ value: 'web', label: 'Web' }], allowCustomText: true, allowDismiss: false },
    { questionId: 'tools', header: 'Choice', prompt: 'Choose tools', required: true, selection: 'multiple', options: [{ value: 'a,b', label: 'Build' }, { value: 'test', label: 'Test' }], allowCustomText: true, allowDismiss: false },
    { questionId: 'notes', header: 'Notes', prompt: 'Any notes?', required: false, selection: 'single', options: [], allowCustomText: true, allowDismiss: false },
  ],
};

describe('InteractionPanel', () => {
  it('advances single choice, keeps multiple choices together, and submits stable question and option identities', async () => {
    const respond = vi.fn().mockResolvedValue(undefined);
    const container = await render(<InteractionPanel request={request} onResponse={respond} />);
    expect(container.querySelectorAll('[role="tab"]')).toHaveLength(3);
    await act(async () => container.querySelector<HTMLInputElement>('input[value="web"]')!.click());
    expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain('Choice');
    expect(container.querySelector('[role="tabpanel"]:not([hidden])')?.textContent).toContain('Choose tools');
    await act(async () => container.querySelector<HTMLInputElement>('input[value="a,b"]')!.click());
    await act(async () => container.querySelector<HTMLInputElement>('input[value="test"]')!.click());
    expect(container.querySelector('[role="tabpanel"]:not([hidden])')?.textContent).toContain('Choose tools');
    await act(async () => button(container, 'Next').click());
    await type(container.querySelector<HTMLInputElement>('input[name="notes-custom"]')!, 'Keep exact values');
    await act(async () => button(container, 'Submit response').click());
    expect(respond).toHaveBeenCalledWith('choose-runtime', {
      kind: 'question', answers: [
        { questionId: 'runtime', selectedValues: ['web'] },
        { questionId: 'tools', selectedValues: ['a,b', 'test'] },
        { questionId: 'notes', selectedValues: [], customText: 'Keep exact values' },
      ],
    });
    expect(container.querySelectorAll('[role="tab"][data-answered="true"]')).toHaveLength(3);
    expect(button(container, 'Submitting…').disabled).toBe(true);
  });

  it('restores a host-owned draft after the interaction component is remounted', async () => {
    function Host({ shown }: { shown: boolean }) {
      const [draft, setDraft] = useState<QuestionDraft>({ answers: {} });
      return shown ? <InteractionPanel request={request} onResponse={async () => undefined} questionDraft={draft} onQuestionDraftChange={setDraft} /> : null;
    }
    const container = await render(<Host shown />);
    await type(container.querySelector<HTMLInputElement>('input[name="runtime-custom"]')!, 'Custom runtime');
    await act(async () => container.querySelectorAll<HTMLButtonElement>('[role="tab"]')[1]!.click());
    await act(async () => container.querySelector<HTMLInputElement>('input[value="a,b"]')!.click());
    await rerender(container, <Host shown={false} />);
    await rerender(container, <Host shown />);
    expect(container.querySelector<HTMLInputElement>('input[name="runtime-custom"]')?.value).toBe('Custom runtime');
    expect(container.querySelector<HTMLInputElement>('input[value="a,b"]')?.checked).toBe(true);
    expect(container.querySelector('[role="tabpanel"]:not([hidden])')?.textContent).toContain('Choose tools');
  });

  it('shows a typed answer within the event itself, even when the owner hands the draft back later', async () => {
    const pending: Array<() => void> = [];
    function Host() {
      const [draft, setDraft] = useState<QuestionDraft>({ answers: {} });
      return <InteractionPanel request={request} onResponse={async () => undefined} questionDraft={draft} onQuestionDraftChange={next => pending.push(() => setDraft(next))} />;
    }
    const container = await render(<Host />);
    const field = container.querySelector<HTMLInputElement>('input[name="runtime-custom"]')!;
    const writes: string[] = [];
    const native = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!;
    Object.defineProperty(field, 'value', { configurable: true, get() { return native.get!.call(this); }, set(value: string) { writes.push(value); native.set!.call(this, value); } });
    for (const text of ['n', 'ni', '你好']) {
      await act(async () => { native.set!.call(field, text); field.dispatchEvent(new Event('input', { bubbles: true })); });
      expect(field.value).toBe(text);
    }
    // The owner's late copies of the draft are the card's own and change nothing.
    await act(async () => { for (const hand of pending.splice(0)) hand(); });
    expect(field.value).toBe('你好');
    expect(writes).toEqual([]);
  });

  it('takes a draft the owner changes on its own, such as a reset', async () => {
    function Host({ draft }: { draft: QuestionDraft | undefined }) {
      return <InteractionPanel request={request} onResponse={async () => undefined} questionDraft={draft} onQuestionDraftChange={() => undefined} />;
    }
    const container = await render(<Host draft={undefined} />);
    await type(container.querySelector<HTMLInputElement>('input[name="runtime-custom"]')!, 'Typed here');
    await rerender(container, <Host draft={{ answers: { runtime: { selectedValues: [], customText: 'From elsewhere' } } }} />);
    expect(container.querySelector<HTMLInputElement>('input[name="runtime-custom"]')?.value).toBe('From elsewhere');
    await rerender(container, <Host draft={undefined} />);
    expect(container.querySelector<HTMLInputElement>('input[name="runtime-custom"]')?.value).toBe('');
  });

  it('returns to the missing required question without sending an incomplete response', async () => {
    const respond = vi.fn();
    const container = await render(<InteractionPanel request={request} onResponse={respond} />);
    await act(async () => container.querySelectorAll<HTMLButtonElement>('[role="tab"]')[2]!.click());
    await act(async () => button(container, 'Submit response').click());
    expect(respond).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('requires an answer');
    expect(container.querySelector('[role="tabpanel"]:not([hidden])')?.textContent).toContain('Choose a runtime');
  });

  it('sends plan revision feedback only with rejection and keeps it after a failed submission', async () => {
    const respond = vi.fn().mockRejectedValueOnce(new Error('Try again')).mockResolvedValue(undefined);
    const plan: AgentInteractionRequest = { kind: 'plan_approval', requestId: 'plan', plan: 'Review **all** steps', allowedActions: ['approve', 'reject'] };
    const container = await render(<InteractionPanel request={plan} onResponse={respond} />);
    await showChanges(container);
    await type(container.querySelector<HTMLTextAreaElement>('textarea')!, 'Include a rollback');
    await act(async () => container.querySelector<HTMLButtonElement>('[data-action="reject"]')!.click());
    expect(respond).toHaveBeenLastCalledWith('plan', { kind: 'plan_approval', action: 'reject', feedback: 'Include a rollback' });
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Try again');
    expect(container.querySelector('textarea')?.value).toBe('Include a rollback');
    await act(async () => container.querySelector<HTMLButtonElement>('[data-action="approve"]')!.click());
    expect(respond).toHaveBeenLastCalledWith('plan', { kind: 'plan_approval', action: 'approve' });
  });
  it.each([
    ['approve', 'allow', 'approve'], ['approve_and_resume', 'allow', 'approve_and_resume'], ['approve', 'not-now', 'reject'],
  ] as const)('on a plan that allows %s, the %s choice sends %s', async (allowed, choice, action) => {
    const respond = vi.fn().mockResolvedValue(undefined);
    const plan: AgentInteractionRequest = { kind: 'plan_approval', requestId: 'plan', plan: 'Review all steps', allowedActions: [allowed, 'reject'] };
    const container = await render(<InteractionPanel request={plan} onResponse={respond} />);
    await act(async () => container.querySelector<HTMLButtonElement>(`[data-choice="${choice}"]`)!.click());
    expect(respond).toHaveBeenCalledExactlyOnceWith('plan', { kind: 'plan_approval', action });
  });
});

function button(container: HTMLElement, text: string): HTMLButtonElement {
  const result = [...container.querySelectorAll<HTMLButtonElement>('button')].find((candidate) => candidate.textContent === text);
  if (!result) throw new Error(`Button not found: ${text}`);
  return result;
}

async function type(input: HTMLInputElement | HTMLTextAreaElement, value: string): Promise<void> {
  await act(async () => {
    const prototype = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

it('shows every recorded question without requiring a response callback', async () => {
  const container = await render(<InteractionPanel request={request} readOnly />);
  expect(container.textContent).not.toContain('Interaction unavailable');
  const panels = Array.from(container.querySelectorAll<HTMLFieldSetElement>('[role="tabpanel"]'));
  expect(panels).toHaveLength(3);
  expect(panels.every(panel => !panel.hidden)).toBe(true);
  expect(container.querySelector('input')?.matches(':disabled')).toBe(true);
});

it('displays a recorded external action without an actionable external link', async () => {
  const container = await render(<InteractionPanel readOnly request={{ kind: 'external_action', requestId: 'login', title: 'Authorize', message: 'Open authorization', url: 'https://example.com/authorize' }} />);
  expect(container.textContent).toContain('Open authorization');
  expect(container.textContent).toContain('https://example.com/authorize');
  expect(container.querySelector('a[href]')).toBeNull();
  expect(container.querySelector('button')?.matches(':disabled')).toBe(true);
});

it('preserves an unsubmitted answer across a connection interruption', async () => {
 const respond = vi.fn().mockResolvedValue(undefined);
 const container = await render(<InteractionPanel request={request} onResponse={respond} />);
 await type(container.querySelector<HTMLInputElement>('input[name="runtime-custom"]')!, 'Keep this answer');
 await rerender(container, <InteractionPanel request={request} waitingForConnection />);
 expect(container.querySelector<HTMLInputElement>('input[name="runtime-custom"]')?.value).toBe('Keep this answer');
 expect(container.querySelector('input')?.matches(':disabled')).toBe(true);
 await rerender(container, <InteractionPanel request={request} onResponse={respond} />);
 expect(container.querySelector<HTMLInputElement>('input[name="runtime-custom"]')?.value).toBe('Keep this answer');
 expect(respond).not.toHaveBeenCalled();
});

it('does not offer a card from the saved copy as answerable while the conversation syncs, and says why', async () => {
  const respond = vi.fn().mockResolvedValue(undefined);
  const container = await render(<InteractionPanel request={request} onResponse={respond} syncing />);
  expect(container.querySelector('input')?.matches(':disabled')).toBe(true);
  expect(container.querySelector('[role="status"]')?.textContent).toBe('Checking that this is still waiting for you…');
  expect(container.textContent).not.toContain('Waiting for connection');
  await rerender(container, <InteractionPanel request={request} onResponse={respond} />);
  expect(container.querySelector('input')?.matches(':disabled')).toBe(false);
  expect(container.querySelector('[role="status"]')).toBeNull();
  expect(respond).not.toHaveBeenCalled();
});

it('does not answer an approval while syncing even when its button is activated', async () => {
  const respond = vi.fn().mockResolvedValue(undefined);
  const approval: AgentInteractionRequest = { kind: 'tool_approval', requestId: 'write', toolCallId: 'call', toolName: 'Write', summary: 'Allow Write?',
    detail: { type: 'write', filePath: '/w/notes.md' }, allowedDecisions: ['allow', 'deny'], allowScopes: ['once'] };
  const container = await render(<InteractionPanel request={approval} onResponse={respond} syncing />);
  for (const control of container.querySelectorAll<HTMLButtonElement>('button')) expect(control.matches(':disabled')).toBe(true);
  for (const control of container.querySelectorAll<HTMLButtonElement>('button')) await act(async () => control.click());
  expect(respond).not.toHaveBeenCalled();
});
