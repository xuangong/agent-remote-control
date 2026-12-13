import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AgentComposer } from '@orchardworks/agent-client-web/react';
import { remoteSessionState } from '@orchardworks/agent-client';
import { replicaState } from '../../src/test/fixtures.js';
import '../../src/session-view-styles';

// The composer with the editor of image drafts, as a conversation shows it. Every message it sends is kept in `window.sent`.
const sent: string[] = [];
(window as unknown as { sent: string[] }).sent = sent;
function Fixture() {
  const [draft, setDraft] = useState('');
  return <AgentComposer sessionState={remoteSessionState(replicaState, 'ready')} state={replicaState} draft={draft}
    imageDraftBinding={{ scope: 'fixture', key: 'view:return' }} onDraftChange={setDraft} onSendMessage={async text => { sent.push(text); }} />;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
