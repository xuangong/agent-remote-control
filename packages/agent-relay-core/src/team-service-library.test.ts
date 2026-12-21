import { describe, expect, it } from 'vitest';
import type { AccountLibrary, WindowGroup } from '@orchardworks/agent-remote-protocol';
import { createBrokerState } from './broker-state.js';
import type { Host, RemoteHostBrokerState } from './broker-types.js';
import { checkedRelayState, emptyRelayState, validateRelayState } from './state.js';
import { hostedAuthNamespace } from './hosted-auth.js';
import { createTeamService } from './team-service.js';

// The account's shared records through the Relay's real Team save path: validation and capacity checks run as they do in the Relay.
const botId = (n: number) => 'b_' + n.toString(16).padStart(32, '0');
// Chief is a standing bot with an id; Reviewer is a view without one (a temporary or not yet enrolled bot), which has no inbox.
const people = [{ name: 'Chief', provider: 'claude', standing: true }, { name: 'Reviewer', provider: 'codex', standing: false }];

const auth = { origin: 'https://relay.example', issuer: 'https://issuer.example', secret: 'test-secret' };
const tenant = (subject: string, library: AccountLibrary) => ({ subject, namespace: hostedAuthNamespace(auth, subject),
  broker: { keys: [], hosts: [], bindings: [], creations: [], library } });
const roundTrip = <T>(value: T): T => JSON.parse(JSON.stringify(value));

function relay(initialState: RemoteHostBrokerState = { keys: [], hosts: [], bindings: [], creations: [] }, pair = false) {
  const members = pair ? people.map(item => ({ ...item, provider: 'codex', standing: true })) : people;
  const host = { id: 'mac', installationId: 'i', name: 'mac', providers: [], legacyDsh: false, generation: 1, pending: new Map(), streams: new Map(), tasks: 1, teamManagement: true } as unknown as Host;
  const brokerState = createBrokerState({ initialState, now: () => 1_000, onStateChange: async () => {}, keepsAssociations: false, keepsSharing: false });
  brokerState.hosts.set('mac', host);
  const group = { window: { id: 'g', title: 'g', revision: 1, views: members.map((person, index) => ({ id: `v${index}`, placement: 'primary',
    binding: { hostId: 'mac', providerId: person.provider, nativeSessionId: `s${index}`, title: `s${index}` } })) },
  bots: { rank: 'm', members: Object.fromEntries(members.map((person, index) => [`v${index}`, { name: person.name, ...(person.standing ? { botId: botId(index + 1) } : {}) }])) } } as unknown as WindowGroup;
  const { teams } = createTeamService({ brokerState, options: { assistantGroups: () => [group] } as never, now: () => 1_000, requireHost: () => host,
    rpc: (async () => ({ status: 200, headers: {}, body: '{}' })) as never,
    assertAssociationOpen: () => {}, associationSource: ((_host: Host, providerId: string, nativeSessionId: string) => ({ controllerId: 'mac', providerId, nativeSessionId })) as never, prefixRecords: (() => []) as never });
  return { act: teams.chainAction.bind(teams), brokerState, teams: () => brokerState.teams, call: (action: Record<string, unknown>) => teams.hostCall('mac', action as never) as Promise<any> };
}

describe('the account library through the Relay save path', () => {
  it('protects inactive accounts during whole-state loads and cached commits without rewriting the original backup', () => {
    const legacy = emptyRelayState(auth);
    const hidden = { id: 'f00000001', text: 'Project only.', at: 1, via: 'review' as const };
    legacy.tenants = [
      tenant('active', { about: [], skills: [] }),
      tenant('inactive', { about: [hidden], skills: [] }),
      tenant('shelf', { about: [], skills: [], aboutShelf: { log: [hidden], notes: [] } }),
    ];
    for (const read of [checkedRelayState, validateRelayState]) {
      const protectedState = read(legacy, auth);
      expect(protectedState.tenants.map(row => row.broker.library?.aboutVersion)).toEqual([undefined, 0, 0]);
      expect(protectedState.tenants[1]!.broker.library!.about).toEqual([hidden]);
      expect(protectedState.tenants[2]!.broker.library!.aboutShelf!.log).toEqual([hidden]);
      expect(checkedRelayState(protectedState, auth)).toBe(protectedState);
      expect(validateRelayState(roundTrip(protectedState), auth, true)).toEqual(protectedState);
      expect(legacy.tenants[1]!.broker.library).not.toHaveProperty('aboutVersion');
    }
  });

  it('restores the exact pending decision, committed values and receipts across restarts without sharing pending or legacy text', async () => {
    const original = { id: 'f00000001', text: 'Use metric.', at: 1 };
    const hidden = { id: 'f00000002', text: 'Only maps.', at: 2, via: 'review' as const };
    const initial = tenant('owner', { about: [original, hidden], skills: [], aboutShelf: { log: [{ ...hidden, id: 'f00000003' }], notes: [] } });
    const owner = { providerId: 'codex', nativeSessionId: 's0' };
    const first = relay(initial.broker, true);
    await expect(first.act({ action: 'about_set', about: [] })).rejects.toThrow(/Reload/);
    await expect(first.act({ action: 'about_forget', fact: original.id })).rejects.toThrow(/Reload/);
    expect(first.brokerState.library!.about).toEqual([original, hidden]);
    const add = await first.call({ action: 'remember_about_person', owner, text: 'Use UTC.', tier: 'profile' });
    await first.act({ action: 'about_decide', proposal: add.proposal, decision: 'approve', version: 0 });
    const rewrite = await first.call({ action: 'remember_about_person', owner, text: 'Use miles.', tier: 'profile', replace: original.id });
    const pending = await first.call({ action: 'forget_about_person', owner, fact: original.id });
    const restore = (from: ReturnType<typeof relay>) => {
      const backup = emptyRelayState(auth);
      backup.tenants.push({ ...initial, broker: from.brokerState.snapshot() });
      const restored = validateRelayState(roundTrip(backup), auth, true).tenants[0]!.broker;
      const next = relay(restored, true);
      expect(next.brokerState.library).toEqual(from.brokerState.library);
      return next;
    };
    const second = restore(first);
    const invalid = emptyRelayState(auth);
    invalid.tenants.push({ ...initial, broker: roundTrip(first.brokerState.snapshot()) });
    invalid.tenants[0]!.broker.library!.aboutVersion = 0;
    expect(() => validateRelayState(invalid, auth, true)).toThrow(/unsupported Relay state/);
    expect(first.brokerState.library!.aboutVersion).toBe(1);
    expect(second.brokerState.library).toMatchObject({ aboutVersion: 1, aboutApprovals: [{ proposal: add.proposal }],
      aboutProposals: [{ id: rewrite.proposal, target: { text: original.text } }, { id: pending.proposal, op: 'remove' }] });
    const share = (await second.call({ action: 'bot_enablement' })).library;
    expect(share.about.map((item: { text: string }) => item.text)).toEqual([original.text, 'Use UTC.']);
    expect(JSON.stringify(share)).not.toMatch(/Only maps|Use miles|aboutProposals|aboutApprovals/);
    const recall = { action: 'recall', owner: { ...owner, nativeSessionId: 's1' }, about: 'person', query: '' };
    expect((await second.call(recall)).entries).toHaveLength(2);
    expect(JSON.stringify(await second.call(recall))).not.toMatch(/Only maps|Use miles/);
    await expect(second.act({ action: 'about_set', about: [] })).rejects.toThrow(/Reload/);
    await expect(second.act({ action: 'about_decide', proposal: rewrite.proposal, decision: 'approve', version: 0 })).rejects.toThrow(/Reload/);
    await second.act({ action: 'about_decide', proposal: rewrite.proposal, decision: 'approve', version: 1 });
    const third = restore(second);
    expect(third.brokerState.library!.aboutVersion).toBe(2);
    expect(third.brokerState.library!.aboutApprovals).toHaveLength(2);
    expect(third.brokerState.library!.aboutProposals).toBeUndefined();
    for (const proposal of [rewrite.proposal, pending.proposal]) {
      await expect(third.act({ action: 'about_decide', proposal, decision: 'approve', version: 2 })).rejects.toThrow(/no longer pending/);
    }
    expect((await third.call({ action: 'bot_enablement' })).library.about).toMatchObject([{ text: 'Use UTC.' }, { text: 'Use miles.' }]);
    expect(third.brokerState.library!.about).toContainEqual(hidden);
    expect(JSON.stringify(await third.call(recall))).not.toMatch(/Only maps|Use metric/);
  });

  it('a bot saves a fact and a skill while a view of the account has no standing id: both are saved and only standing bots are told', async () => {
    const { call, act, brokerState, teams } = relay();
    const owner = { providerId: 'claude', nativeSessionId: 's0' };
    await call({ action: 'remember_about_person', owner, text: 'Prefers short answers.', tier: 'profile' });
    expect(brokerState.library?.about).toEqual([]);
    const proposal = brokerState.library!.aboutProposals![0]!.id;
    const decisions = await Promise.allSettled([0, 1].map(() => act({ action: 'about_decide', proposal, decision: 'approve', version: 0 })));
    expect(decisions.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(brokerState.snapshot().library?.aboutApprovals).toEqual([{ proposal, botId: botId(1), at: 1000, version: 1, op: 'add', fact: brokerState.library!.about[0]!.id }]);
    expect((await call({ action: 'bot_enablement' })).library).not.toHaveProperty('aboutApprovals');
    await call({ action: 'save_skill', owner, name: 'release-notes', description: 'How to write release notes.', body: 'Summarise the changes.' });
    expect(brokerState.library?.about.map(fact => fact.text)).toEqual(['Prefers short answers.']);
    expect(brokerState.library?.skills.map(skill => skill.name)).toEqual(['release-notes']);
    expect(teams().map(team => team.inbox?.botId)).toEqual([botId(1)]);
    expect(teams()[0]!.messages.at(-1)!.text).toContain('Prefers short answers.');
  });
});
