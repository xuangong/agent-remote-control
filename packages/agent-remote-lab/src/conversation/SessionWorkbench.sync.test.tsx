import { act, type ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import type { AgentReplicaState, ConversationSync } from '@orchardworks/agent-client';
import type { AgentInteractionRequest } from '@orchardworks/agent-remote-protocol';
import { render } from '../test/setup.js';
import { replicaState } from '../test/fixtures.js';
import { SessionWorkbench } from './ConversationSurface.js';
import { AssistantDetailsHostContext } from './assistant/details-host.js';
import { ToastProvider } from '../kernel/Toast.js';
import { deviceSyncTrace } from '../kernel/device-sync-trace.js';

const approval: AgentInteractionRequest = { kind: 'tool_approval', requestId: 'write', toolCallId: 'call', toolName: 'Write', summary: 'Allow Write?',
  detail: { type: 'write', filePath: '/w/notes.md' }, allowedDecisions: ['allow', 'deny'], allowScopes: ['once'] };
const withRequest = (timeline: Partial<AgentReplicaState['timeline']> = {}): AgentReplicaState =>
  ({ ...replicaState, pendingInteractions: [approval], timeline: { ...replicaState.timeline, ...timeline } });

afterEach(() => { vi.restoreAllMocks(); });

function mount(state: AgentReplicaState, reports: Array<ConversationSync | undefined>): Promise<HTMLDivElement> {
  const host = { surface: 'panel' as const, open: false, setOpen() {}, reportSync: (sync: ConversationSync | undefined) => { reports.push(sync); } };
  const node: ReactNode = <ToastProvider><AssistantDetailsHostContext.Provider value={host}>
    <SessionWorkbench state={state} sessionStatus="ready" actions={{ respondToInteraction: async () => {} }} headingMode="assistant" />
  </AssistantDetailsHostContext.Provider></ToastProvider>;
  return render(node);
}
const approvalButtons = (container: HTMLElement) => [...container.querySelectorAll<HTMLButtonElement>('.agent-tool-approval button')];

it('reports syncing and keeps a saved request from being answered while the rows are the device copy', async () => {
  const reports: Array<ConversationSync | undefined> = [];
  const container = await mount(withRequest({ restoredFromDevice: true }), reports);
  expect(reports.at(-1)).toBe('syncing');
  expect(approvalButtons(container).length).toBeGreaterThan(0);
  for (const button of approvalButtons(container)) expect(button.matches(':disabled')).toBe(true);
});

it('reports nothing and offers the request once the rows are confirmed by the Relay', async () => {
  const reports: Array<ConversationSync | undefined> = [];
  const container = await mount(withRequest(), reports);
  expect(reports.at(-1)).toBeUndefined();
  expect(approvalButtons(container).length).toBeGreaterThan(0);
  for (const button of approvalButtons(container)) expect(button.matches(':disabled')).toBe(false);
});

it('reports the saved-history wording while the device is offline, and syncing once the network answers', async () => {
  const reports: Array<ConversationSync | undefined> = [];
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  await mount(withRequest({ restoredFromDevice: true }), reports);
  expect(reports.at(-1)).toBe('offline_saved');
  online.mockReturnValue(true);
  await act(async () => { window.dispatchEvent(new Event('online')); });
  expect(reports.at(-1)).toBe('syncing');
});

it('records its Syncing on this device, by stage, for Trace and the Replica Inspector', async () => {
  const agentId = 'agent-sync-trace';
  await mount({ ...withRequest({ restoredFromDevice: true }), agent: { ...replicaState.agent!, id: agentId } }, []);
  expect(deviceSyncTrace.episodes(agentId)).toEqual([{ startedAt: expect.any(Number), steps: [{ stage: 'first_page', at: expect.any(Number) }] }]);
});

it('says no background work from a saved copy the Relay has not confirmed, and says it once the copy is confirmed (V13, V28)', async () => {
  const running = { id: 'watch', kind: 'monitor' as const, title: 'tail -f deploy.log', startedAt: '2026-12-14T10:00:00.000Z', status: 'running' as const };
  const withWork = (timeline: Partial<AgentReplicaState['timeline']> = {}): AgentReplicaState => ({ ...replicaState, timeline: { ...replicaState.timeline, ...timeline },
    agent: { ...replicaState.agent!, runtimeInfo: { ...replicaState.agent!.runtimeInfo, backgroundTasks: [running] } } });
  const saved = await mount(withWork({ restoredFromDevice: true }), []);
  expect(saved.querySelector('.agent-background-line')).toBeNull();
  const confirmed = await mount(withWork(), []);
  expect(confirmed.querySelector('.agent-background-line summary')?.textContent).toBe('1 running in the background');
});

it('says In the background on a live idle tile until its last command exits', async () => {
  const show = (status: 'running' | 'completed') => render(<SessionWorkbench sessionStatus="ready" headingMode="tile" actions={{}}
    state={{ ...replicaState, agent: { ...replicaState.agent!, status: 'idle', activeTurn: null, runtimeInfo: { ...replicaState.agent!.runtimeInfo,
      backgroundTasks: [{ id: 'job', kind: 'command', title: 'sleep 25', startedAt: '2026-12-19T14:00:00Z', status }] } } }} />);
  expect((await show('running')).querySelector('.lab-tile-chip')?.textContent).toBe('In the background');
  expect((await show('completed')).querySelector('.lab-tile-chip')?.textContent).toBe('Idle');
});
