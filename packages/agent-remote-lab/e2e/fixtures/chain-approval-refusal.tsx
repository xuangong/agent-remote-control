import { createRoot } from 'react-dom/client';
import type { AgentInteractionRequest } from '@orchardworks/agent-remote-protocol';
import { browserLocale, LocaleProvider } from '@orchardworks/agent-client-web/react';
import { LabWorkbench } from '../../src/conversation/LabWorkbench.js';
import { deviceChoices } from '../../src/kernel/device-choices.js';
import { ToastProvider } from '../../src/kernel/Toast.js';
import { replicaState } from '../../src/test/fixtures.js';
import '../../src/session-view-styles';

/**
 * A bot's tool approval that offers "for this chain in this folder". The Controller refuses that choice without effect the first time (`?code=` names the
 * refusal, `chain_unknown` by default) and accepts every other answer, as it does: the card stays answerable. `window.calls` lists what was answered.
 */
const request: Extract<AgentInteractionRequest, { kind: 'tool_approval' }> = {
  kind: 'tool_approval', requestId: 'chain-bash', toolCallId: 'call-1', toolName: 'Bash', summary: 'Run the checks',
  detail: { type: 'shell', command: 'npm run check' }, allowedDecisions: ['allow', 'deny'], allowScopes: ['once', 'policy'],
  policies: [{ policyId: 'chain-folder', description: 'Allow every tool use in this folder for every bot of this chain, until the chain ends.' }],
};
const code = new URLSearchParams(location.search).get('code') ?? 'chain_unknown';
document.documentElement.lang = browserLocale() === 'zh' ? 'zh-CN' : 'en';
const calls: string[] = [];
(window as unknown as { calls: string[] }).calls = calls;
let refused = false;
const agent = { ...replicaState.agent!, status: 'waiting' as const, pendingInteractions: [request], capabilities: { ...replicaState.agent!.capabilities, cancel: true } };

createRoot(document.getElementById('root')!).render(<LocaleProvider language={deviceChoices().language}><ToastProvider><div className="lab-shell" style={{ display: 'block' }}>
  <LabWorkbench state={{ ...replicaState, agent, pendingInteractions: [request], timeline: { ...replicaState.timeline, hasOlder: false, entries: [] } }} sessionStatus="ready"
    actions={{ sendMessage: async () => undefined, cancel: async () => undefined, respondToInteraction: async (_id, response) => {
      const chain = response.kind === 'tool_approval' && response.decision === 'allow' && response.scope === 'policy';
      calls.push(chain ? 'chain' : 'once');
      if (chain && !refused) { refused = true; throw Object.assign(new Error('The operation was rejected without side effects.'), { code }); }
    } }} />
</div></ToastProvider></LocaleProvider>);
