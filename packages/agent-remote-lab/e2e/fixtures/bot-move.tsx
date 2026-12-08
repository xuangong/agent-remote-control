// Moving a bot to another computer (`bot-migration.md`): the real details of a bot on its Setup tab, with the Computer section and the move dialog,
// over a stub of the Relay's move routes. `?state=idle|proposal|working|refused|other` picks what the stub answers: a bot that may move, one that
// proposed a move, one in the middle of a turn, a Relay that refuses the start as overloaded, and a target folder that is another repository
// with local changes. The folder check answers ready otherwise, the branch pending. A start answers the checkpoint phase, and the next read
// says the bot moved. The starts are kept in `window.moveStarts`, the folder checks in `window.moveChecks`. The words follow the browser's language.
import { createRoot } from 'react-dom/client';
import type { MoveReadiness, MoveStatus, MoveTarget } from '@orchardworks/agent-remote-protocol';
import { MoveRefused } from '@orchardworks/agent-client';
import { LocaleProvider } from '@orchardworks/agent-client-web/react';
import { bindLanguage } from '@orchardworks/agent-client-web/browser';
import { AssistantDetails, type AssistantRef } from '../../src/conversation/assistant/AssistantDetails.js';
import type { MoveChoice } from '../../src/conversation/assistant/MoveDialog.js';
import '../../src/session-view-styles';
import '../../src/features/chats/bot-workspace.css';
import './orchard-primitives.css';

const params = new URLSearchParams(location.search);
const state = params.get('state') ?? 'idle';
const starts: MoveTarget[] = (window as unknown as { moveStarts: MoveTarget[] }).moveStarts = [];
const checks: MoveTarget[] = (window as unknown as { moveChecks: MoveTarget[] }).moveChecks = [];
const readiness: MoveReadiness = state === 'other'
  ? { ready: false, checks: [{ key: 'folder', state: 'pass' }, { key: 'repository', state: 'pass' }, { key: 'same_repository', state: 'fail', code: 'other_repository' }, { key: 'branch', state: 'skipped' },
    { key: 'clean', state: 'warn', code: 'local_changes', changes: 3 }, { key: 'provider', state: 'pass' }] }
  : { ready: true, checks: [{ key: 'folder', state: 'pass' }, { key: 'repository', state: 'pass' }, { key: 'same_repository', state: 'pass' }, { key: 'branch', state: 'pending', code: 'branch_pending' },
    { key: 'clean', state: 'pass' }, { key: 'provider', state: 'pass' }] };
const hosts = [
  { id: 'mac', name: 'Mac mini', online: true, providers: [{ providerId: 'claude', displayName: 'Claude Code' }] },
  { id: 'linux', name: 'Build server', online: true, providers: [{ providerId: 'claude', displayName: 'Claude Code' }, { providerId: 'codex', displayName: 'Codex' }] },
  { id: 'laptop', name: 'MacBook Air', online: false, providers: [{ providerId: 'claude', displayName: 'Claude Code' }] },
];
const base: MoveStatus = { botId: 'b_' + '1'.repeat(32), current: { hostId: 'mac', providerId: 'claude', cwd: '/Users/me/projects/parser' },
  moves: [{ at: Date.now() - 3 * 86_400_000, from: { hostId: 'linux', providerId: 'codex', nativeSessionId: 'a' }, to: { hostId: 'mac', providerId: 'claude', nativeSessionId: 'b' }, by: 'person' }],
  ...(state === 'proposal' ? { proposal: { at: Date.now() - 60_000, hostId: 'linux', providerId: 'codex', cwd: '/srv/repos/parser', reason: 'Mac mini has been overloaded for an hour; the build server is idle.' } } : {}) };
let current: MoveStatus = base;
const move: MoveChoice = { name: 'Atlas', activity: state === 'working' ? 'working' : 'idle', hosts,
  status: async () => current,
  check: async target => { checks.push(target); return readiness; },
  start: async target => {
    starts.push(target);
    if (state === 'refused') throw new MoveRefused('target_overloaded', 'That computer is overloaded.');
    const now = Date.now(), { proposal: _done, ...rest } = base;
    current = { ...rest, move: { phase: 'moved', target, by: 'person', startedAt: now, updatedAt: now + 5_000 } };
    return { ...rest, move: { phase: 'checkpoint', target, by: 'person', startedAt: now, updatedAt: now, deadline: now + 600_000 } };
  } };
const sheet = innerWidth < 700;
const assistant: AssistantRef = { id: base.botId, name: 'Atlas', role: 'Parser lead', move,
  where: { host: 'Mac mini', hostId: 'mac', online: true, provider: 'Claude Code', earlier: [] } };
const details = <AssistantDetails assistant={assistant} surface={sheet ? 'sheet' : 'panel'} onClose={() => {}} defaultTab="setup" />;
createRoot(document.getElementById('root')!).render(<LocaleProvider language={bindLanguage(document, localStorage, window)}>
  {sheet ? details : <aside className="lab-assistant-details" style={{ width: 380, height: 720, overflow: 'auto' }}>{details}</aside>}</LocaleProvider>);
