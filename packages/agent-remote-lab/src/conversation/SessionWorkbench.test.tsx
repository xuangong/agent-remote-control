import { act, useState } from 'react';
import { SESSION_CONNECTION_PATTERN } from '@orchardworks/agent-client/testing';
import { describe, expect, it, vi } from 'vitest';
import { render, setPromptText } from '../test/setup.js';
import { replicaState } from '../test/fixtures.js';
import { SessionWorkbench } from './ConversationSurface.js';
import { LabWorkbench } from './LabWorkbench.js';
import { SessionControlNotice } from './SessionControlNotice.js';
import { SessionHeadingActions } from './SessionHeadingActions.js';
import { ToastProvider } from '../kernel/Toast.js';
import type { AgentReplicaState } from '@orchardworks/agent-client';
import { createTimelineRenderModel } from '@orchardworks/agent-client-web/react';

it('uses only the containing toolbar disclosure when heading actions move into the timeline', async () => {
  const change = vi.fn();
  let switchHeading!: (value: 'inline' | 'toolbar') => void;
  function Harness() {
    const [headingMode, setHeadingMode] = useState<'inline' | 'toolbar'>('inline'); switchHeading = setHeadingMode;
    return <SessionWorkbench state={replicaState} sessionStatus="ready" actions={{}} headingMode={headingMode}
      sessionManager={<SessionHeadingActions alwaysCollapsed><button type="button" onClick={change}>Change session</button></SessionHeadingActions>} />;
  }
  const container = await render(<Harness />);
  const inlineMenu = container.querySelector<HTMLDivElement>('.lab-session-heading-actions-panel')!;
  expect(inlineMenu.hidden).toBe(true);
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="More session actions"]')!.click());
  expect(inlineMenu.hidden).toBe(false);
  await act(async () => switchHeading('toolbar'));
  const toolbar = container.querySelector<HTMLElement>('[role="toolbar"][aria-label="Session actions"]')!;
  expect(toolbar.querySelector('[aria-label="More session actions"]')).toBeNull();
  expect(toolbar.querySelector('.lab-session-heading-actions-panel')).toBeNull();
  const action = [...toolbar.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Change session')!;
  expect(action.closest('[inert]')).not.toBeNull();
  await act(async () => toolbar.querySelector<HTMLButtonElement>('[aria-label="Expand session actions"]')!.click());
  expect(action.closest('[inert], [hidden]')).toBeNull();
  await act(async () => action.click());
  expect(change).toHaveBeenCalledOnce();
  await act(async () => toolbar.querySelector<HTMLButtonElement>('[aria-label="Collapse session actions"]')!.click());
  expect(action.closest('[inert]')).not.toBeNull();
  await act(async () => switchHeading('inline'));
  expect(container.querySelectorAll('[aria-label="More session actions"]')).toHaveLength(1);
  expect(container.querySelector<HTMLDivElement>('.lab-session-heading-actions-panel')!.hidden).toBe(true);
});

it('keeps the original composer dock editable without native state in draft-only mode', async () => {
  const send = vi.fn();
  const container = await render(<LabWorkbench draftOnly sessionStatus="disconnected" messageDraft="Local owner" actions={{ sendMessage: send }} />);
  expect(container.querySelector<HTMLElement>('.lab-composer-dock')!.hidden).toBe(false);
  expect(container.querySelector<HTMLTextAreaElement>('[data-testid="prompt-input"]')).toMatchObject({ value: 'Local owner', disabled: false });
  const submit = container.querySelector<HTMLButtonElement>('[data-testid="prompt-submit"]')!;
  expect(submit.disabled).toBe(true); await act(async () => submit.click()); expect(send).not.toHaveBeenCalled();
});

it('shows native ownership before the first snapshot while keeping the draft and mutations blocked', async () => {
  const send = vi.fn(), takeControl = vi.fn(async () => {});
  const container = await render(<LabWorkbench draftOnly sessionStatus="disconnected" messageDraft="Local owner" actions={{ sendMessage: send }}
    nativeTakeover={<SessionControlNotice connected control={{ access: 'read_only', available: false,
      nativeOwner: { kind: 'native_cli', generation: 'owner-1' } }} onTakeControl={takeControl} />} />);
  const button = container.querySelector<HTMLButtonElement>('[aria-label="Interrupt and take control"]');
  expect(button).not.toBeNull();
  expect(button!.closest('[hidden]')).toBeNull();
  expect(button!.disabled).toBe(false);
  expect(container.textContent).toContain('Taking over interrupts its running work.');
  expect(container.querySelector<HTMLTextAreaElement>('[data-testid="prompt-input"]')).toMatchObject({ value: 'Local owner', readOnly: true });
  expect(container.querySelector('[data-testid="prompt-submit"]')).toBeNull();
  expect(takeControl).not.toHaveBeenCalled();
  await act(async () => button!.click());
  expect(takeControl).toHaveBeenCalledOnce();
  expect(send).not.toHaveBeenCalled();
});

it("says the CLI's reason for refusing a session and offers a Retry, never a take-over (O48)", async () => {
  const takeControl = vi.fn(async () => {});
  const container = await render(<SessionControlNotice connected control={{ access: 'read_only', available: false, nativeRefusal: { reason: 'writer_elsewhere' } }} onTakeControl={takeControl} />);
  expect(container.textContent).toContain('Another process is the active writer of this session');
  expect(container.textContent).not.toMatch(/take over|interrupt/i);
  const retry = container.querySelector<HTMLButtonElement>('[aria-label="Retry"]')!;
  expect(retry.textContent).toBe('Retry');
  await act(async () => retry.click());
  expect(takeControl).toHaveBeenCalledOnce();
});

it('does not infer native takeover from a disconnected draft without an owner', async () => {
  const takeControl = vi.fn(async () => {});
  const container = await render(<LabWorkbench draftOnly sessionStatus="disconnected" actions={{ takeControl }} />);
  expect(container.querySelector('.lab-session-control')).toBeNull();
  expect(takeControl).not.toHaveBeenCalled();
});

it('renders the same conversation and composer through product and standalone composition', async () => {
  const props = { state: replicaState, sessionStatus: 'ready' as const, actions: {}, messageDraft: 'Keep my draft' };
  const standalone = await render(<SessionWorkbench {...props} />);
  const product = await render(<LabWorkbench {...props} />);
  expect(standalone.querySelector('[aria-label="Agent timeline"]')).not.toBeNull();
  expect(standalone.querySelector('[aria-label="Agent timeline"]')!.textContent).toBe(product.querySelector('[aria-label="Agent timeline"]')!.textContent);
  expect(standalone.querySelector<HTMLTextAreaElement>('[data-testid="prompt-input"]')!.value).toBe('Keep my draft');
  expect(product.querySelector<HTMLTextAreaElement>('[data-testid="prompt-input"]')!.value).toBe('Keep my draft');
  expect(standalone.querySelector('a[href*="auth"]')).toBeNull();
});

it('keeps recordings read-only even when mutation and takeover actions are supplied', async () => {
  const sendMessage = vi.fn(), takeControl = vi.fn();
  const container = await render(<SessionWorkbench state={replicaState} sessionStatus="ready" readOnly actions={{ sendMessage, takeControl }} messageDraft="Recorded text" />);
  const submit = container.querySelector<HTMLButtonElement>('[data-testid="prompt-submit"]');
  if (submit) { expect(submit.disabled).toBe(true); await act(async () => submit.click()); }
  expect(container.querySelector('[aria-label="Take control"]')).toBeNull();
  expect(sendMessage).not.toHaveBeenCalled();
  expect(takeControl).not.toHaveBeenCalled();
});


it('renders authoritative idle activity even when retained turn metadata is present', async () => {
  const state = { ...replicaState, agent: { ...replicaState.agent!, status: 'idle' as const,
    activeTurn: { turnId: 'retained', startedAt: '2026-09-26T00:00:00Z' } } };
  const container = await render(<SessionWorkbench state={state} sessionStatus="ready" actions={{}} />);
  expect(container.querySelector('.lab-conversation-status')!.textContent).toBe('Ready');
  expect(container.querySelector('[data-testid="agent-activity-label"]')!.textContent).toBe('Ready');
  expect(container.querySelector('[data-testid="turn-elapsed"]')).toBeNull();
});

it('keeps session search in a visible heading instead of over the Timeline', async () => {
  let switchHeading!: (value: 'inline' | 'toolbar') => void;
  function Harness() {
    const [headingMode, setHeadingMode] = useState<'inline' | 'toolbar'>('inline'); switchHeading = setHeadingMode;
    return <SessionWorkbench state={replicaState} sessionStatus="ready" actions={{}} headingMode={headingMode} />;
  }
  const container = await render(<Harness />);
  const triggers = () => container.querySelectorAll<HTMLButtonElement>('[aria-label="Search this session"]');
  expect(triggers()).toHaveLength(1);
  expect(triggers()[0]!.closest('.lab-session-heading')).not.toBeNull();
  expect(container.querySelector('[role="toolbar"][aria-label="Session actions"]')).toBeNull();
  await act(async () => triggers()[0]!.click());
  expect(container.querySelector('[aria-label="Search session history"]')).not.toBeNull();
  expect(triggers()[0]!.hidden).toBe(false);
  expect(triggers()[0]!.getAttribute('aria-expanded')).toBe('true');
  await act(async () => triggers()[0]!.click());
  expect(container.querySelector('[aria-label="Search session history"]')).toBeNull();

  await act(async () => switchHeading('toolbar'));
  expect(triggers()).toHaveLength(1);
  expect(triggers()[0]!.closest('[role="toolbar"][aria-label="Session actions"]')).not.toBeNull();
});

it('does not open session search from an image portal but keeps the timeline shortcut', async () => {
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: { configurable: true, value() { this.open = true; } },
    close: { configurable: true, value() { this.open = false; } },
  });
  const binding = { resourceId: 'image', locator: './image.png', status: 'available' as const };
  const image = { status: 'available' as const, mediaType: 'image/png', byteLength: 1, sha256: 'image', contentBase64: 'AA==' };
  const state: AgentReplicaState = { ...replicaState, resources: { image },
    timeline: { ...replicaState.timeline, entries: [{ providerId: 'recorded', seqStart: 1, seqEnd: 1, timestamp: '2026-09-30T00:00:00Z',
    sourceSeqRanges: [], collapsed: [], resources: [binding], item: { type: 'assistant_message', text: '![Screenshot](./image.png)' },
  }] } };
  const container = await render(<SessionWorkbench state={state} sessionStatus="ready" actions={{
    resolveResource: async () => binding, requestResource: async () => image,
  }} />);
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Open image: Screenshot"]')!.click());
  const dialog = document.querySelector('dialog[aria-label="Image preview"]')!;
  expect(dialog).not.toBeNull();
  const search = container.querySelector<HTMLButtonElement>('[aria-label="Search this session"]')!;
  await act(async () => dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', metaKey: true, bubbles: true, cancelable: true })));
  expect(search.getAttribute('aria-expanded')).toBe('false');
  await act(async () => dialog.querySelector<HTMLButtonElement>('[aria-label="Close image preview"]')!.click());
  await act(async () => container.querySelector('[data-testid="timeline"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true, cancelable: true })));
  expect(search.getAttribute('aria-expanded')).toBe('true');
});

it('reopens a collapsed runtime notice group when the same search result is requested again', async () => {
  const state: AgentReplicaState = { ...replicaState, timeline: { ...replicaState.timeline, hasOlder: false,
    entries: ['First runtime notice', 'Second runtime notice'].map((message, index) => ({
      providerId: 'recorded', seqStart: index + 1, seqEnd: index + 1, timestamp: '2026-10-03T00:00:00Z',
      sourceSeqRanges: [], collapsed: [], resources: [], item: { type: 'error', message },
    })),
  } };
  const container = await render(<SessionWorkbench state={state} sessionStatus="ready" actions={{}} />);
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Search this session"]')!.click());
  await act(async () => {
    const input = container.querySelector<HTMLInputElement>('[aria-label="Search session history"]')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Second runtime');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    const scope = container.querySelector<HTMLSelectElement>('[aria-label="Search scope"]')!;
    scope.value = 'all'; scope.dispatchEvent(new Event('change', { bubbles: true }));
  });
  const next = container.querySelector<HTMLButtonElement>('[aria-label="Next search result"]')!;
  expect(next.disabled).toBe(false);
  await act(async () => next.click());
  const toggle = container.querySelector<HTMLButtonElement>('.agent-notice-toggle')!;
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  const target = '.agent-timeline-entry[data-entry-key="recorded:2:error"]';
  expect(container.querySelector(target)?.getAttribute('data-inspected')).toBe('true');
  await act(async () => toggle.click());
  expect(container.querySelector(target)).toBeNull();
  await act(async () => next.click());
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  expect(container.querySelector(target)?.textContent).toContain('Second runtime notice');
});

it('keeps session search open when a collapsible toolbar view is tapped on the entry a search result revealed', async () => {
  const state: AgentReplicaState = { ...replicaState, timeline: { ...replicaState.timeline, hasOlder: false,
    entries: ['First runtime notice', 'Second runtime notice'].map((message, index) => ({
      providerId: 'recorded', seqStart: index + 1, seqEnd: index + 1, timestamp: '2026-10-03T00:00:00Z',
      sourceSeqRanges: [], collapsed: [], resources: [], item: { type: 'error', message },
    })),
  } };
  const container = await render(<SessionWorkbench state={state} sessionStatus="ready" actions={{}} headingMode="toolbar" />);
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Expand session actions"]')!.click());
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Search this session"]')!.click());
  await act(async () => {
    const input = container.querySelector<HTMLInputElement>('[aria-label="Search session history"]')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Second runtime');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    const scope = container.querySelector<HTMLSelectElement>('[aria-label="Search scope"]')!;
    scope.value = 'all'; scope.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Next search result"]')!.click());
  const revealed = container.querySelector<HTMLElement>('.agent-timeline-entry[data-inspected="true"]')!;
  await act(async () => { revealed.dispatchEvent(new Event('pointerdown', { bubbles: true })); });
  expect(container.querySelector('.agent-session-search')).not.toBeNull();
  expect(container.querySelector('.agent-timeline-entry[data-inspected="true"]')).not.toBeNull();
  await act(async () => { container.querySelector('.agent-timeline-entry:not([data-inspected])')!.dispatchEvent(new Event('pointerdown', { bubbles: true })); });
  expect(container.querySelector('.agent-session-search')).toBeNull();
});

it('collapses the session actions and closes search for a press on an entry highlighted from Trace', async () => {
  const state: AgentReplicaState = { ...replicaState, timeline: { ...replicaState.timeline, hasOlder: false,
    entries: ['First runtime notice', 'Second runtime notice'].map((message, index) => ({
      providerId: 'recorded', seqStart: index + 1, seqEnd: index + 1, timestamp: '2026-10-03T00:00:00Z',
      sourceSeqRanges: [], collapsed: [], resources: [], item: { type: 'error', message },
    })),
  } };
  const traced = createTimelineRenderModel(state.timeline.entries)[0]!.key;
  const container = await render(<SessionWorkbench state={state} sessionStatus="ready" actions={{}} headingMode="toolbar" revealEntry={{ key: traced, requestId: 1 }} />);
  const highlighted = container.querySelector<HTMLElement>(`.agent-timeline-entry[data-entry-key="${traced}"]`)!;
  expect(highlighted.dataset.inspected).toBe('true');
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Expand session actions"]')!.click());
  await act(async () => { highlighted.dispatchEvent(new Event('pointerdown', { bubbles: true })); });
  expect(container.querySelector('[aria-label="Expand session actions"]')).not.toBeNull();
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Expand session actions"]')!.click());
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Search this session"]')!.click());
  expect(container.querySelector('.agent-session-search')).not.toBeNull();
  await act(async () => { highlighted.dispatchEvent(new Event('pointerdown', { bubbles: true })); });
  expect(container.querySelector('.agent-session-search')).toBeNull();
});

it('retains an editable draft and history tools while handoff blocks native mutations', async () => {
  const sendMessage = vi.fn(), setSessionSetting = vi.fn(), executeCommand = vi.fn();
  const view = await render(<SessionWorkbench state={replicaState} sessionStatus="ready" mutationBlocked
    messageDraft="Keep working on this draft" composerStatus={<p>Handing off…</p>}
    actions={{ sendMessage, setSessionSetting, executeCommand }} />);
  expect(view.querySelector<HTMLTextAreaElement>('[data-testid="prompt-input"]')).toMatchObject({ value: 'Keep working on this draft', disabled: false });
  const send = view.querySelector<HTMLButtonElement>('[data-testid="prompt-submit"]')!;
  expect(send.disabled).toBe(true); await act(async () => send.click());
  expect(view.querySelector('[aria-label="Search this session"]')).not.toBeNull();
  expect(view.querySelector('[aria-label="Take control"]')).toBeNull();
  expect(view.textContent).toContain('Handing off…');
  expect(sendMessage).not.toHaveBeenCalled(); expect(setSessionSetting).not.toHaveBeenCalled(); expect(executeCommand).not.toHaveBeenCalled();
}, 5000);

it('keeps handoff recovery visible before a native session is available', async () => {
  const view = await render(<SessionWorkbench sessionStatus="disconnected" actions={{}} composerStatus={<p>Confirming the original handoff</p>} />);
  const notice = [...view.querySelectorAll('p')].find(item => item.textContent === 'Confirming the original handoff')!;
  expect(notice).toBeDefined(); expect(notice.closest('[hidden]')).toBeNull();
}, 5000);

// Owner decision 5 (I1): a capacity refusal and a pause are L3 facts (Trace, Replica Inspector); the conversation says nothing.
it('keeps a stream capacity refusal and a pause out of the conversation, in the replica for diagnosis', async () => {
  const message = 'Too many sessions are open across your browsers and devices (limit 64). Close tabs, windows or session views you no longer use.';
  const resume = 'Paused to free a connection for a window used more recently. Return to this window to resume.';
  for (const diagnostic of [{ code: 'session_capacity', message, recoverable: true }, { code: 'session_paused', message: resume, recoverable: true }]) {
    const state: AgentReplicaState = { ...replicaState, diagnostics: [diagnostic] };
    const view = await render(<SessionWorkbench state={state} sessionStatus="disconnected" actions={{}} />);
    expect(view.querySelector('[role="alert"]')).toBeNull();
    expect(view.textContent).not.toContain(diagnostic.message);
    expect(view.textContent).not.toMatch(SESSION_CONNECTION_PATTERN);
  }
});

it('shows what follows the conversation even before it has loaded, so messages waiting for an offline Host are visible', async () => {
  const container = await render(<SessionWorkbench state={undefined} sessionStatus="connecting" attachingAgentId="agent" actions={{}}
    timelineEnd={<div className="waiting-message">Waiting for Mac mini</div>} />);
  expect(container.querySelector('.lab-empty-state')).toBeNull();
  expect(container.querySelector('.waiting-message')?.textContent).toBe('Waiting for Mac mini');
});

it('says why a conversation cannot open yet when its Host is offline', async () => {
  const container = await render(<SessionWorkbench state={undefined} sessionStatus="connecting" attachingAgentId="" actions={{}}
    loadingNotice={{ title: 'Mac mini is offline', detail: 'The conversation appears here when it is back. Messages you send now wait for it.' }} />);
  const empty = container.querySelector('.lab-empty-state')!;
  expect(empty.querySelector('h3')?.textContent).toBe('Mac mini is offline');
  expect(empty.querySelector('p')?.textContent).toBe('The conversation appears here when it is back. Messages you send now wait for it.');
});


it('says no connection word in the heading, the notes or a toast while the session catches up, checks control and loses its link', async () => {
  vi.useFakeTimers();
  try {
    let update!: (status: 'catching_up' | 'disconnected' | 'ready') => void;
    const checking: AgentReplicaState = { ...replicaState, sessionControl: { access: 'checking', available: false } };
    function Harness() {
      const [status, setStatus] = useState<'catching_up' | 'disconnected' | 'ready'>('catching_up');
      update = setStatus;
      return <ToastProvider><SessionWorkbench state={checking} sessionStatus={status} draftSessionKey="session" actions={{ sendMessage: async () => {} }} /></ToastProvider>;
    }
    const view = await render(<Harness />);
    for (const status of ['catching_up', 'disconnected', 'ready'] as const) {
      await act(async () => update(status));
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
      const said = [...view.querySelectorAll('.lab-conversation-status, .lab-control-note, .lab-toast')].map(node => node.textContent).join(' ');
      expect(said, status).not.toMatch(SESSION_CONNECTION_PATTERN);
      expect(view.querySelector('.lab-toast'), status).toBeNull();
    }
  } finally { vi.useRealTimers(); }
});

it('shows the composer with an enabled editor before the first Snapshot when the view has a session to open', async () => {
  const view = await render(<SessionWorkbench state={undefined} sessionStatus="connecting" draftSessionKey="session" attachingAgentId="" actions={{}} />);
  const dock = view.querySelector<HTMLElement>('.lab-composer-dock')!;
  expect(dock.hidden).toBe(false);
  expect(view.querySelector<HTMLTextAreaElement>('[data-testid="prompt-input"]')!.disabled).toBe(false);
  expect(view.querySelector('.lab-empty-state')).toBeNull();
  expect(view.textContent).not.toMatch(SESSION_CONNECTION_PATTERN);
  const none = await render(<SessionWorkbench state={undefined} sessionStatus="idle" actions={{}} />);
  expect(none.querySelector('.lab-empty-state h3')?.textContent).toBe('Start with a Provider');
});

it('says an offline Host once on the page, and keeps the composer enabled', async () => {
  const offline = (await render(<SessionWorkbench state={replicaState} sessionStatus="ready" draftSessionKey="session" host={{ online: false, name: 'Mac mini' }} actions={{ sendMessage: async () => {} }} />));
  expect(offline.textContent!.split('Mac mini is offline').length - 1).toBe(1);
  expect(offline.querySelector<HTMLTextAreaElement>('[data-testid="prompt-input"]')!.disabled).toBe(false);
  // While the conversation is still opening, its loading notice says it, and the composer does not repeat it.
  const opening = await render(<SessionWorkbench state={undefined} sessionStatus="connecting" draftSessionKey="session" attachingAgentId="" host={{ online: false, name: 'Mac mini' }}
    loadingNotice={{ title: 'Mac mini is offline', detail: 'The conversation appears here when it is back.' }} actions={{}} />);
  expect(opening.textContent!.split('Mac mini is offline').length - 1).toBe(1);
});

it('keeps the typed text, the waiting message and the focus when the Window pane replaces the stand-in, and sends the message once the session is ready', async () => {
  vi.useFakeTimers();
  try {
    const send = vi.fn(async () => {});
    const pane = (kind: 'stand-in' | 'window' | 'ready') => kind === 'stand-in'
      ? <LabWorkbench key="stand-in" draftOnly opening draftSessionKey="target" sessionStatus="catching_up" actions={{ sendMessage: send }} />
      : <LabWorkbench key="window" draftSessionKey="target" state={replicaState} sessionStatus={kind === 'ready' ? 'ready' : 'catching_up'} actions={{ sendMessage: send }} />;
    let show!: (kind: 'stand-in' | 'window' | 'ready') => void;
    function Harness() { const [kind, setKind] = useState<'stand-in' | 'window' | 'ready'>('stand-in'); show = setKind; return pane(kind); }
    const container = await render(<Harness />);
    const input = () => container.querySelector<HTMLTextAreaElement>('[data-testid="prompt-input"]')!;
    await act(async () => { input().focus(); setPromptText(input(), 'Queued while opening'); input().dispatchEvent(new Event('input', { bubbles: true })); });
    await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="prompt-submit"]')!.click());
    expect(container.querySelector('[data-testid="pending-send"]')?.textContent).toContain('Sending');
    await act(async () => { setPromptText(input(), 'Draft in progress'); input().dispatchEvent(new Event('input', { bubbles: true })); });
    const standIn = input();
    await act(async () => show('window'));
    expect(input()).not.toBe(standIn);
    expect(input().value).toBe('Draft in progress');
    expect(container.querySelectorAll('[data-testid="pending-send"]')).toHaveLength(1);
    expect(document.activeElement).toBe(input());
    expect(send).not.toHaveBeenCalled();
    await act(async () => show('ready'));
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith('Queued while opening');
  } finally { vi.useRealTimers(); }
});

it("says the account's usage limit and when it resets beside the composer, which stays open (gap 3)", async () => {
  const resetsAt = Date.now() + 60 * 60_000;
  const limited: AgentReplicaState = { ...replicaState, agent: { ...replicaState.agent!, runtimeInfo: { ...replicaState.agent!.runtimeInfo, usageLimit: { resetsAt } } } };
  const container = await render(<SessionWorkbench state={limited} sessionStatus="ready" actions={{ sendMessage: vi.fn() }} />);
  expect(container.querySelector('.lab-composer-host-notice')?.textContent).toMatch(/^This account's usage limit resets (today|tomorrow) at \d\d:\d\d\. Messages you send wait and go out then\.$/);
  expect(container.querySelector<HTMLTextAreaElement>('[data-testid="prompt-input"]')!.disabled).toBe(false);
  const reset: AgentReplicaState = { ...replicaState, agent: { ...replicaState.agent!, runtimeInfo: { ...replicaState.agent!.runtimeInfo, usageLimit: { resetsAt: Date.now() - 1 } } } };
  const after = await render(<SessionWorkbench state={reset} sessionStatus="ready" actions={{ sendMessage: vi.fn() }} />);
  expect(after.querySelector('.lab-composer-host-notice')).toBeNull();
});

describe('an entry a message search asks to reveal', () => {
  const entry = (seq: number) => ({ providerId: 'recorded', itemKey: `item-${seq}`, seqStart: seq, seqEnd: seq, timestamp: '2026-10-03T00:00:00Z',
    sourceSeqRanges: [], collapsed: [], resources: [], item: { type: 'assistant_message' as const, text: `Reply ${seq}` } });
  const from = (first: number): AgentReplicaState => ({ ...replicaState, timeline: { ...replicaState.timeline, hasOlder: first > 1,
    entries: Array.from({ length: 7 - first }, (_, index) => entry(first + index)) } });

  function Harness({ initial, reveal, older }: { initial: AgentReplicaState; reveal: string; older(state: AgentReplicaState): AgentReplicaState }) {
    const [state, setState] = useState(initial);
    return <SessionWorkbench state={state} sessionStatus="ready" headingMode="toolbar" revealEntry={{ key: reveal, requestId: 1, align: 'center', loadOlder: true }}
      actions={{ loadOlder: async () => { loaded.push(state.timeline.entries[0]!.seqStart); setState(older(state)); } }} />;
  }
  const loaded: number[] = [];

  it('loads older pages one at a time until the timeline holds the entry, then shows it', async () => {
    loaded.length = 0;
    const container = await render(<Harness initial={from(5)} reveal="item-1" older={state => from(Math.max(1, state.timeline.entries[0]!.seqStart - 2))} />);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(loaded).toEqual([5, 3]);
    expect(container.querySelector<HTMLElement>('.agent-timeline-entry[data-entry-key="item-1"]')?.dataset.inspected).toBe('true');
  });

  it('stops when a page brings nothing older', async () => {
    loaded.length = 0;
    const container = await render(<Harness initial={from(5)} reveal="item-0" older={state => ({ ...state, timeline: { ...state.timeline, entries: [...state.timeline.entries] } })} />);
    for (let turn = 0; turn < 3; turn++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(loaded).toEqual([5]);
    expect(container.querySelector('.agent-timeline-entry[data-inspected="true"]')).toBeNull();
  });
});

describe('the control that loads earlier activity', () => {
  const entry = (seq: number) => ({ providerId: 'recorded', itemKey: `item-${seq}`, seqStart: seq, seqEnd: seq, timestamp: '2026-10-03T00:00:00Z',
    sourceSeqRanges: [], collapsed: [], resources: [], item: { type: 'assistant_message' as const, text: `Reply ${seq}` } });
  const from = (first: number): AgentReplicaState => ({ ...replicaState, timeline: { ...replicaState.timeline, hasOlder: true,
    entries: Array.from({ length: 7 - first }, (_, index) => entry(first + index)) } });

  function Harness({ initial, older }: { initial: AgentReplicaState; older(state: AgentReplicaState): AgentReplicaState | Error }) {
    const [state, setState] = useState(initial);
    return <SessionWorkbench state={state} sessionStatus="ready" headingMode="toolbar"
      actions={{ loadOlder: async () => { const next = older(state); if (next instanceof Error) throw next; setState(next); } }} />;
  }
  const button = (container: HTMLElement) => container.querySelector<HTMLButtonElement>('.agent-load-older');
  const press = async (container: HTMLElement) => { await act(async () => { button(container)!.click(); }); await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); }); };

  it('stays while a read brings older rows and the Relay says there are more', async () => {
    const container = await render(<Harness initial={from(5)} older={state => from(state.timeline.entries[0]!.seqStart - 2)} />);
    expect(button(container)?.textContent).toBe('Load earlier activity');
    await press(container);
    expect(container.querySelector('.agent-timeline-entry[data-entry-key="item-3"]')).not.toBeNull();
    expect(button(container)?.textContent).toBe('Load earlier activity');
  });

  it('is gone once a read brings nothing older, though the page still claims older history', async () => {
    const container = await render(<Harness initial={from(1)} older={state => ({ ...state, timeline: { ...state.timeline, entries: [...state.timeline.entries] } })} />);
    await press(container);
    expect(button(container)).toBeNull();
    expect(container.querySelector('.agent-history-controls')).toBeNull();
    expect(container.querySelector('.agent-timeline-entry[data-entry-key="item-1"]')).not.toBeNull();
  });

  it('stays with the failure when a read fails, so it can be tried again', async () => {
    const container = await render(<Harness initial={from(5)} older={() => new Error('The Host is offline.')} />);
    await press(container);
    expect(button(container)?.textContent).toBe('Load earlier activity');
    expect(container.querySelector('.agent-history-error')?.textContent).toBe('The Host is offline.');
  });
});
