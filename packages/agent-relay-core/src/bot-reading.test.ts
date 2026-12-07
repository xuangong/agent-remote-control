import type { WindowGroup } from '@orchardworks/agent-remote-protocol';
import { describe, expect, it } from 'vitest';

import { createBotReading } from './bot-reading.js';
import { journalSessionKey } from './journal-sessions.js';

// Smart reading of bots' main sessions (`bot-migration.md`, M1): the session a bot's view shows is read from its journal whatever the
// per-Host switch says; a sub-session, a triage, a review and a plain session follow the switch.
const BOT = 'b_' + 'a'.repeat(32);
const group = (views: Array<{ id: string; hostId: string; nativeSessionId: string; botId?: string }>): WindowGroup => ({
  window: { schemaVersion: 3, id: 'g', title: 'Team', revision: 1, selectedPrimaryViewId: views[0]!.id, selectedViewId: views[0]!.id,
    views: views.map(view => ({ id: view.id, placement: 'primary', binding: { hostId: view.hostId, providerId: 'claude', nativeSessionId: view.nativeSessionId, title: view.id } })) },
  bots: { rank: 'm', members: Object.fromEntries(views.filter(view => view.botId).map(view => [view.id, { botId: view.botId!, name: view.id }])) },
}) as unknown as WindowGroup;

describe('which sessions are read from their journal', () => {
  const groups = [group([{ id: 'chief', hostId: 'mac', nativeSessionId: 'main-1', botId: BOT }, { id: 'plain', hostId: 'mac', nativeSessionId: 'plain-1' }])];

  it('reads a bot\'s main session from its journal with the switch off', () => {
    const reading = createBotReading({ groups: () => groups, switchOn: () => false });
    expect(reading.isBotMain('mac', journalSessionKey('claude', 'main-1'))).toBe(true);
    expect(reading.readingEnabled('mac', 'claude', journalSessionKey('claude', 'main-1'))).toBe(true);
  });

  it('leaves a sub-session, a plain view and the same session id on another Host to the switch', () => {
    const reading = createBotReading({ groups: () => groups, switchOn: () => false });
    expect(reading.readingEnabled('mac', 'claude', journalSessionKey('claude', 'worker-1'))).toBe(false);
    expect(reading.readingEnabled('mac', 'claude', journalSessionKey('claude', 'plain-1'))).toBe(false);
    expect(reading.readingEnabled('linux', 'claude', journalSessionKey('claude', 'main-1'))).toBe(false);
    const on = createBotReading({ groups: () => groups, switchOn: (hostId, providerId) => hostId === 'mac' && providerId === 'claude' });
    expect(on.readingEnabled('mac', 'claude', journalSessionKey('claude', 'worker-1'))).toBe(true);
  });

  it('follows a bot that moved: the session its view shows now is the one read', () => {
    let current = groups;
    const reading = createBotReading({ groups: () => current, switchOn: () => false });
    current = [group([{ id: 'chief', hostId: 'linux', nativeSessionId: 'main-2', botId: BOT }])];
    expect(reading.readingEnabled('linux', 'claude', journalSessionKey('claude', 'main-2'))).toBe(true);
    expect(reading.readingEnabled('mac', 'claude', journalSessionKey('claude', 'main-1'))).toBe(false);
  });

  it('reads no session as a bot\'s on a Relay without bots', () => {
    const reading = createBotReading({ switchOn: () => false });
    expect(reading.readingEnabled('mac', 'claude', journalSessionKey('claude', 'main-1'))).toBe(false);
  });
});
