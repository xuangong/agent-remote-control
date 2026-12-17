import { describe, expect, it, vi } from 'vitest';
import { CHAIN_LIMIT } from '@orchardworks/agent-remote-protocol';
import { createBrokerState } from './broker-state.js';
import type { Host, RemoteHostBrokerState } from './broker-types.js';
import { createTeamService } from './team-service.js';
import { clearTeamQuarantine } from './team-quarantine.js';

const NOW = 1_000;
const host = (id: string, extra: Partial<Host> = {}): Host => ({ id, installationId: `installation-${id}`, name: id, providers: [], legacyDsh: false, generation: 1, pending: new Map(), streams: new Map(), ...extra });
const saved = (): RemoteHostBrokerState => ({ keys: [], hosts: [], bindings: [], creations: [] });

function service(hosts: Host[] = [], rpcResult: { status: number; body: string } = { status: 200, body: '{"ok":true}' }) {
  const saves: RemoteHostBrokerState[] = [];
  const brokerState = createBrokerState({ initialState: saved(), now: () => NOW, onStateChange: async state => { saves.push(state); }, keepsAssociations: false, keepsSharing: false });
  const byId = new Map(hosts.map(item => [item.id, item]));
  for (const item of hosts) brokerState.hosts.set(item.id, item);
  const requireHost = (id: string) => { const found = byId.get(id); if (!found) throw new Error('Host unavailable.'); return found; };
  const calls: Array<{ path: string; body: string | undefined }> = [];
  const parts = createTeamService({
    brokerState, options: {}, now: () => NOW, requireHost,
    rpc: (async (_host: Host, _method: string, path: string, _query: unknown, body?: string) => { calls.push({ path, body }); return { status: rpcResult.status, headers: {}, body: rpcResult.body }; }) as never,
    assertAssociationOpen: () => {}, associationSource: (() => { throw new Error('unexpected'); }) as never, prefixRecords: (() => []) as never,
  });
  return { ...parts, brokerState, saves, calls };
}

describe('the chains of an account', () => {
  it('saves a chain with the broker state, and a broker loads it back', async () => {
    const s = service();
    const chain = { id: 'c_0123456789abcdef', cause: 'person' as const, bot: 'b_' + '1'.repeat(32), bots: ['b_' + '1'.repeat(32)], messages: 1, turns: 0, created: 0, depth: 1, usage: { tokens: 0 }, startedAt: NOW, updatedAt: NOW };
    const scope = { id: chain.id, bots: new Set<string>(), messages: 1, created: 0, depth: 1 };
    await s.teams.chains.record(scope, { cause: 'person', bot: chain.bot });
    expect(s.saves.at(-1)?.chains).toEqual([chain]);
    const loaded = createBrokerState({ initialState: s.saves.at(-1)!, now: () => NOW, onStateChange: async () => {}, keepsAssociations: false, keepsSharing: false });
    expect(loaded.chains).toEqual([chain]);
    expect(() => createBrokerState({ initialState: { ...saved(), chains: [{ ...chain, id: 'not a chain' }] }, now: () => NOW, onStateChange: async () => {}, keepsAssociations: false, keepsSharing: false })).toThrow('Invalid saved chains.');
  });

  it('records the person\'s choice for a new chain when the account already keeps the most chains: the oldest goes', async () => {
    const s = service(), bot = 'b_' + '1'.repeat(32), id = (n: number) => `c_${n.toString(16).padStart(16, '0')}`;
    for (let n = 0; n < CHAIN_LIMIT; n++) await s.teams.chains.record({ id: id(n), bots: new Set<string>(), messages: 1, created: 0, depth: 1 }, { cause: 'person', bot });
    // A turn the person began has no chain until it ends: the choice starts it.
    await s.teams.chains.approve(id(CHAIN_LIMIT), { cause: 'person', bot }, '/repo');
    expect(s.brokerState.chains).toHaveLength(CHAIN_LIMIT);
    expect(s.brokerState.chains!.find(chain => chain.id === id(CHAIN_LIMIT))?.approvals).toEqual([{ cwd: '/repo', at: NOW, applied: 0 }]);
    expect(await s.teams.chains.covers(id(CHAIN_LIMIT), bot, '/repo')).toBe(true);
  });
});

describe('the Host guards of Teams', () => {
  it('refuses a Host that has not announced Team management', async () => {
    const s = service([host('h', { providers: [{ providerId: 'codex' } as never] })]);
    expect(() => (s.teams as any).ports.assertHost('h', 'codex')).toThrow('Update the Controller to use Teams.');
  });

  it('refuses a provider the Host does not serve and accepts one it does', () => {
    const s = service([host('h', { teamManagement: true as never, providers: [{ providerId: 'codex' } as never] })]);
    expect(() => (s.teams as any).ports.assertHost('h', 'claude')).toThrow(/unavailable/i);
    expect(() => (s.teams as any).ports.assertHost('h', 'codex')).not.toThrow();
  });

  it('asks for a Controller update before a generic handoff of a Team member', () => {
    const recipients = service([host('h')]);
    expect(() => (recipients.teams as any).ports.assertRecipientSupport('h')).not.toThrow();
    expect(() => (recipients.teams as any).ports.assertRecipientSupport('h', true)).toThrowError(expect.objectContaining({ code: 'team_succession_upgrade_required', status: 409 }));
    const handoff = service([host('h', { teamSuccession: 1 as never })]);
    expect(() => (handoff.teams as any).ports.assertRecipientSupport('h', true)).not.toThrow();
  });
});


describe('the refusals of a Team save', () => {
  const inbox = (botId: string) => ({ id: 't1', operationId: 'op', revision: 1, title: 'Inbox', status: 'active', source: { hostId: 'h', providerId: 'codex', nativeSessionId: 's', title: 'Inbox' },
    members: [{ id: 'm', role: 'requester', hostId: 'h', providerId: 'codex', name: 'Inbox', responsibility: 'Main session.', creation: 'reserved', activity: 'unknown', summary: '', updatedAt: NOW }],
    messages: [], inbox: { botId }, createdAt: NOW, updatedAt: NOW });
  const save = (record: unknown) => (service().teams as any).ports.change((teams: unknown[]) => { teams.push(record); });

  it('says which Team fails validation and the field it breaks, not only that it is invalid nor that storage is full', async () => {
    await expect(save(inbox('not-a-bot-id'))).rejects.toThrow("A Team record is invalid: the inbox of not-a-bot-id (t1) at /inbox/botId: Expected string to match '^b_[0-9a-f]{32}$'.");
    const ready = inbox('b_' + '1'.repeat(32));
    ready.members[0] = { ...ready.members[0]!, creation: 'ready' };
    await expect(save(ready)).rejects.toThrow('A Team record is invalid: the inbox of b_' + '1'.repeat(32) + ' (t1) at /members/0: a ready member names its native session.');
  });

  it('keeps saying that storage is full only when a bound is reached', async () => {
    const oversized = { ...inbox('b_' + '1'.repeat(32)), messages: Array.from({ length: 12 }, (_, index) => ({ id: `m${index}`, from: 'm', to: 'm', text: 'x'.repeat(16_000), status: 'queued', createdAt: NOW })) };
    await expect(save(oversized)).rejects.toThrow('Team storage capacity reached.');
  });

  it('lets a Team stored invalid block only writes to itself: the account\'s other writes go on, and a write that makes it valid is taken', async () => {
    clearTeamQuarantine();
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const bot = 'b_' + '1'.repeat(32), kept = { ...inbox('not-a-bot-id'), id: 'kept' }, other = { ...inbox(bot), id: 'other' };
      const brokerState = createBrokerState({ initialState: { ...saved(), teams: [kept, other] as never }, now: () => NOW, onStateChange: async () => {}, keepsAssociations: false, keepsSharing: false });
      const { teams } = createTeamService({ brokerState, options: {}, now: () => NOW, requireHost: () => { throw new Error('Host unavailable.'); }, rpc: (async () => { throw new Error('unexpected'); }) as never,
        assertAssociationOpen: () => {}, associationSource: (() => { throw new Error('unexpected'); }) as never, prefixRecords: (() => []) as never });
      const change = (update: (list: any[]) => void) => (teams as any).ports.change(update);
      await change(list => { list.find(team => team.id === 'other').title = 'Renamed'; });
      await change(list => { list.push({ ...inbox(bot), id: 'new' }); });
      expect(brokerState.teams.map(team => [team.id, team.title])).toEqual([['kept', 'Inbox'], ['other', 'Renamed'], ['new', 'Inbox']]);
      await expect(change(list => { list.find(team => team.id === 'kept').title = 'Still invalid'; })).rejects.toThrow('A Team record is invalid: the inbox of not-a-bot-id (kept) at /inbox/botId');
      expect(brokerState.teams[0]!.title).toBe('Inbox');
      await change(list => { list.find(team => team.id === 'kept').inbox.botId = bot; });
      expect(brokerState.teams[0]!.inbox?.botId).toBe(bot);
    } finally { logged.mockRestore(); clearTeamQuarantine(); }
  });
});
