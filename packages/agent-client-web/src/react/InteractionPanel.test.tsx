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

describe('a request the session refused as no longer pending', () => {
  const approval: AgentInteractionRequest = { kind: 'tool_approval', requestId: 'bash-1', toolCallId: 'call-1', toolName: 'Bash', summary: 'Run a command', detail: { type: 'shell', command: 'echo $HOME' },
    allowedDecisions: ['allow', 'deny'], allowScopes: ['once'] };
  const stale = (messageKey?: 'client.error.staleInteraction') => Object.assign(new Error('Interaction request is no longer pending.'), { code: 'stale_interaction', ...(messageKey ? { messageKey } : {}) });

  it('turns into a notice nobody can click, says it ended, and reports the refusal once with who refused it', async () => {
    const stale1 = vi.fn();
    const container = await render(<InteractionPanel request={approval} onResponse={async () => { throw stale(); }} onStale={stale1} />);
    await act(async () => button(container, 'Allow').click());
    expect(container.querySelector('[role="status"]')?.textContent).toContain('This request is no longer pending');
    expect(container.querySelector('button')).toBeNull();
    expect(stale1).toHaveBeenCalledOnce();
    expect(stale1).toHaveBeenCalledWith({ request: approval, refusedBy: 'controller' });
  });

  it('says the page itself refused when the page\'s own check did', async () => {
    const onStale = vi.fn();
    const container = await render(<InteractionPanel request={approval} onResponse={async () => { throw stale('client.error.staleInteraction'); }} onStale={onStale} />);
    await act(async () => button(container, 'Allow').click());
    expect(onStale).toHaveBeenCalledWith({ request: approval, refusedBy: 'page' });
    onStale.mockClear();
    const held = await render(<InteractionPanel request={approval} onResponse={async () => { throw Object.assign(stale('client.error.staleInteraction'), { held: ['other'] }); }} onStale={onStale} />);
    await act(async () => button(held, 'Allow').click());
    expect(onStale).toHaveBeenCalledWith({ request: approval, refusedBy: 'page', clientHeld: ['other'] });
  });

  it('offers Continue when nothing else waits for the person: it asks to continue, and the notice says what happened to the result', async () => {
    const onContinue = vi.fn().mockResolvedValue(undefined);
    const container = await render(<InteractionPanel request={approval} onResponse={async () => { throw stale(); }} onContinue={onContinue} />);
    await act(async () => button(container, 'Allow').click());
    expect(container.querySelector('[role="status"]')?.textContent).toContain('work may have moved on');
    await act(async () => button(container, 'Continue').click());
    expect(onContinue).toHaveBeenCalledOnce();
  });

  it('offers no Continue unless the timeline offers it, and shows a failed Continue and lets it be tried again', async () => {
    const container = await render(<InteractionPanel request={approval} onResponse={async () => { throw stale(); }} />);
    await act(async () => button(container, 'Allow').click());
    expect([...container.querySelectorAll('button')].map(candidate => candidate.textContent)).toEqual([]);
    const failing = await render(<InteractionPanel request={approval} onResponse={async () => { throw stale(); }} onContinue={async () => { throw new Error('No control.'); }} />);
    await act(async () => button(failing, 'Allow').click());
    await act(async () => button(failing, 'Continue').click());
    expect(failing.querySelector('[role="alert"]')?.textContent).toContain('No control.');
    expect(button(failing, 'Continue').disabled).toBe(false);
  });

  it('does not turn into a notice for any other failure', async () => {
    const container = await render(<InteractionPanel request={approval} onResponse={async () => { throw new Error('Connection lost.'); }} />);
    await act(async () => button(container, 'Allow').click());
    expect(container.textContent).toContain('Connection lost.');
    expect(button(container, 'Allow')).toBeTruthy();
  });
});

describe('a choice for the chain that was refused', () => {
  const chainApproval: AgentInteractionRequest = { kind: 'tool_approval', requestId: 'run', toolCallId: 'call', toolName: 'Bash', summary: 'Run a command',
    detail: { type: 'shell', command: 'ls' }, allowedDecisions: ['allow', 'deny'], allowScopes: ['once', 'policy'], policies: [{ policyId: 'chain-folder', description: 'for this chain' }] };
  const refusal = (code: string) => Object.assign(new Error('The operation was rejected without side effects.'), { code });

  it('says on the card why and that nothing happened, keeps every button live, and lets the person choose again', async () => {
    const respond = vi.fn().mockRejectedValueOnce(refusal('chain_unknown')).mockResolvedValue(undefined);
    const container = await render(<InteractionPanel request={chainApproval} onResponse={respond} />);
    await act(async () => button(container, 'Allow for this chain in this folder').click());
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('No chain to allow for yet. Nothing changed; you can choose again.');
    expect(container.textContent).not.toContain('rejected without side effects');
    for (const label of ['Allow', 'Allow for this chain in this folder', 'Not now']) expect(button(container, label).disabled).toBe(false);
    await act(async () => button(container, 'Allow').click());
    expect(respond).toHaveBeenLastCalledWith('run', { kind: 'tool_approval', decision: 'allow', scope: 'once' });
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });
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
