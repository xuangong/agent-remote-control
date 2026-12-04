import { createRoot } from 'react-dom/client';
import type { AgentInteractionRequest } from '@orchardworks/agent-remote-protocol';
import { LabWorkbench } from '../../src/conversation/LabWorkbench.js';
import { replicaState } from '../../src/test/fixtures.js';
import '../../src/session-view-styles';

/** A card for a request the session no longer holds: every answer is refused as no longer pending, as the Controller refuses it. `?zh` shows the Chinese words. */
const request: Extract<AgentInteractionRequest, { kind: 'tool_approval' }> = {
  kind: 'tool_approval', requestId: 'subagent-bash', toolCallId: 'call-1', toolName: 'Bash', summary: 'A variable in this command can\'t be checked before it runs',
  detail: { type: 'shell', command: 'echo $HOME' }, allowedDecisions: ['allow', 'deny'], allowScopes: ['once'],
};
const calls: string[] = [];
(window as unknown as { calls: string[] }).calls = calls;
const refusal = () => Object.assign(new Error('Interaction request is no longer pending.'), { code: 'stale_interaction' });
const agent = { ...replicaState.agent!, status: 'waiting' as const, pendingInteractions: [request], capabilities: { ...replicaState.agent!.capabilities, cancel: true } };

createRoot(document.getElementById('root')!).render(<div className="lab-shell" style={{ display: 'block' }}><LabWorkbench state={{ ...replicaState, agent, pendingInteractions: [request],
  timeline: { ...replicaState.timeline, hasOlder: false, entries: [] } }} sessionStatus="ready"
actions={{ sendMessage: async text => { calls.push(`send:${text}`); }, cancel: async () => { calls.push('cancel'); }, respondToInteraction: async () => { calls.push('respond'); throw refusal(); } }} /></div>);
