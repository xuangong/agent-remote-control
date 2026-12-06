import { useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { AgentReplicaState } from '@orchardworks/agent-client';
import { AgentChildSessionList } from '@orchardworks/agent-client-web/react';
import { LabWorkbench } from '../../src/conversation/LabWorkbench.js';
import { SessionDirectory } from '../../src/features/sessions/SessionDirectory.js';
import { ChatSessionManager } from '../../src/features/sessions/ChatSessionManager.js';
import { CollapsedConversations } from '../../src/conversation/CollapsedConversations.js';
import { SessionDirectoryClient } from '../../src/kernel/directory-client.js';
import { useSessionEntries } from '../../src/features/sessions/useSessionEntries.js';
import { replicaState } from '../../src/test/fixtures.js';
import '../../src/session-view-styles';

const opened = [{ agentId: 'agent-1', nativeSessionId: 'recorded-session', providerId: 'recorded', title: 'Current session' }];
const directory = new SessionDirectoryClient(location.origin);
directory.cachedPages.set('recorded', { revision: '1', hasMore: false, items: [{
  nativeSessionId: 'recorded-session', providerId: 'recorded', title: 'Current session', state: 'idle', createdAt: '2026-09-18', updatedAt: '2026-09-18',
}] });
const activeTurn = { turnId: 'turn', startedAt: '2026-09-18T00:00:00Z' };
const childSessions = ['running', 'waiting', 'idle', 'closed'].map(status => ({
  nativeSessionId: status, title: `${status} child`, status: status as 'running' | 'waiting' | 'idle' | 'closed', updatedAt: new Date().toISOString(),
}));

function Fixture() {
  const [mode, setMode] = useState('idle');
  const state = useMemo<AgentReplicaState>(() => {
    const status = mode === 'pending' ? 'waiting' : mode === 'running' ? 'running' : mode === 'closed' ? 'closed' : 'idle';
    const pendingInteractions: AgentReplicaState['pendingInteractions'] = mode === 'pending'
      ? [{ kind: 'plan_approval', requestId: 'review', plan: 'Review the plan', allowedActions: ['approve'] }] : [];
    return { ...replicaState, timeline: { ...replicaState.timeline, hasOlder: false },
      agent: { ...replicaState.agent!, status, pendingInteractions: [...pendingInteractions],
        activeTurn: status === 'running' || status === 'waiting' ? activeTurn : null,
        runtimeInfo: { ...replicaState.agent!.runtimeInfo, status },
      },
      pendingInteractions,
    };
  }, [mode]);
  const entries = useSessionEntries(opened, state);
  return <main className="lab-shell" style={{ display: 'block', padding: 16 }}>
    <nav aria-label="Fixture state">{['idle', 'running', 'pending', 'closed'].map(mode => <button key={mode} onClick={() => setMode(mode)}>{mode}</button>)}</nav>
    <div style={{ height: 280 }}><LabWorkbench state={state} sessionStatus="ready" actions={{}} /></div>
    <ChatSessionManager current={entries[0]!} entries={entries} busy={false} onOpen={() => {}} />
    <CollapsedConversations sessions={opened} entries={entries} offset={0} onExpand={() => {}} />
    <SessionDirectory directory={directory} providerId="recorded" activeAgentId="agent-1" opened={opened} known={entries}
      busy={false} revision={0} onOpen={() => {}} onSelect={() => {}} onClose={() => {}} />
    <AgentChildSessionList children={childSessions} onOpenChildSession={() => {}} />
  </main>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
