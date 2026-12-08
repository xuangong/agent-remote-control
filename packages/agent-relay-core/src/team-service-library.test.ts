import { describe, expect, it } from 'vitest';
import type { WindowGroup } from '@orchardworks/agent-remote-protocol';
import { createBrokerState } from './broker-state.js';
import type { Host } from './broker-types.js';
import { createTeamService } from './team-service.js';

// The account's shared records through the Relay's real Team save path: validation and capacity checks run as they do in the Relay.
const botId = (n: number) => 'b_' + n.toString(16).padStart(32, '0');
// Chief is a standing bot with an id; Reviewer is a view without one (a temporary or not yet enrolled bot), which has no inbox.
const people = [{ name: 'Chief', provider: 'claude', standing: true }, { name: 'Reviewer', provider: 'codex', standing: false }];

function relay() {
  const host = { id: 'mac', installationId: 'i', name: 'mac', providers: [], legacyDsh: false, generation: 1, pending: new Map(), streams: new Map(), tasks: 1, teamManagement: true } as unknown as Host;
  const brokerState = createBrokerState({ initialState: { keys: [], hosts: [], bindings: [], creations: [] }, now: () => 1_000, onStateChange: async () => {}, keepsAssociations: false, keepsSharing: false });
  brokerState.hosts.set('mac', host);
  const group = { window: { id: 'g', title: 'g', revision: 1, views: people.map((person, index) => ({ id: `v${index}`, placement: 'primary',
    binding: { hostId: 'mac', providerId: person.provider, nativeSessionId: `s${index}`, title: `s${index}` } })) },
  bots: { rank: 'm', members: Object.fromEntries(people.map((person, index) => [`v${index}`, { name: person.name, ...(person.standing ? { botId: botId(index + 1) } : {}) }])) } } as unknown as WindowGroup;
  const { teams } = createTeamService({ brokerState, options: { assistantGroups: () => [group] } as never, now: () => 1_000, requireHost: () => host,
    rpc: (async () => ({ status: 200, headers: {}, body: '{}' })) as never,
    assertAssociationOpen: () => {}, associationSource: ((_host: Host, providerId: string, nativeSessionId: string) => ({ controllerId: 'mac', providerId, nativeSessionId })) as never, prefixRecords: (() => []) as never });
  return { brokerState, teams: () => brokerState.teams, call: (action: Record<string, unknown>) => teams.hostCall('mac', action as never) as Promise<any> };
}

describe('the account library through the Relay save path', () => {
  it('a bot saves a fact and a skill while a view of the account has no standing id: both are saved and only standing bots are told', async () => {
    const { call, brokerState, teams } = relay();
    const owner = { providerId: 'claude', nativeSessionId: 's0' };
    await call({ action: 'remember_about_person', owner, text: 'Prefers short answers.', tier: 'profile' });
    await call({ action: 'save_skill', owner, name: 'release-notes', description: 'How to write release notes.', body: 'Summarise the changes.' });
    expect(brokerState.library?.about.map(fact => fact.text)).toEqual(['Prefers short answers.']);
    expect(brokerState.library?.skills.map(skill => skill.name)).toEqual(['release-notes']);
    expect(teams().map(team => team.inbox?.botId)).toEqual([botId(1)]);
    expect(teams()[0]!.messages.at(-1)!.text).toContain('Prefers short answers.');
  });
});
