import { describe, expect, it } from 'vitest';
import { RESTORE_DELIVERY_HOLD, isTeam, assistantMessageText, standingUpdateText, type Team, type AccountLibrary, type WindowGroup } from '@orchardworks/agent-remote-protocol';
import { assertTeamQueueCapacity, teamMessageBudgetBytes, validSavedTeam } from './team-delivery.js';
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

  it('filters offline standing inputs before the first poll, retires stale claims and preserves ordinary messages and delivery evidence', async () => {
    const shared = { id: 'f00000001', text: 'Use metric.', at: 1 };
    const local = { id: 'f00000002', text: 'Only maps.', at: 2 };
    const base = relay(tenant('owner', { about: [shared, local], skills: [] }).broker, true);
    await base.call({ action: 'bot_enablement' });
    const backup = roundTrip(base.brokerState.snapshot());
    backup.library!.about[1]!.via = 'review';
    const team = backup.teams!.find(row => row.inbox?.botId === botId(1))!;
    Object.assign(team.members[0]!, { creation: 'ready', activity: 'idle', nativeSessionId: 's0' });
    const full = team.messages[0]!;
    expect(full.text).toContain(local.text);
    const delta = standingUpdateText(`Memory:\n+ f00000003 · on review · Private note.\nAbout the person:\n+ ${local.id} · on review · ${local.text}\n+ ${shared.id} · ${shared.text}`);
    const peer = { ...full, id: 'ordinary', text: assistantMessageText({ messageId: 'm000000000001', from: 'Reviewer', body: delta }) };
    const quote = { ...full, id: 'quoted', text: delta, priority: 'urgent' as const };
    const update = { ...full, id: 'old-update', text: delta };
    const inFlight = { ...full, id: 'claimed', text: delta, status: 'dispatching' as const,
      resolvedTarget: { controllerId: 'mac', providerId: 'codex', nativeSessionId: 's0' } };
    const uncertain = { ...inFlight, id: 'uncertain', status: 'unknown' as const };
    team.messages.push(peer, quote, update, inFlight, uncertain);
    const restored = relay(backup, true);
    const polled = (await restored.call({ action: 'poll' }) as Team[]).find(row => row.id === team.id)!;
    const [first, ordinary, quoted, fresh, claimed, held] = polled.messages;
    expect(ordinary).toEqual(peer);
    expect(quoted).toEqual(quote);
    expect(first!.text).toContain(shared.text);
    expect(first!.text).not.toContain(local.text);
    expect(first).toMatchObject({ id: full.id, status: 'canceled' });
    expect(fresh!.text).toContain('Private note.');
    expect(fresh!.text).toContain('- ' + local.id);
    expect(fresh!.text).toContain(shared.text);
    expect(fresh!.text).not.toContain(local.text);
    expect(fresh).toMatchObject({ id: update.id, status: 'canceled' });
    expect(claimed).toMatchObject({ id: inFlight.id, status: 'canceled', resolvedTarget: inFlight.resolvedTarget, text: fresh!.text });
    expect(held).toMatchObject({ id: uncertain.id, status: 'canceled', resolvedTarget: uncertain.resolvedTarget, text: fresh!.text });
    const claim = (messageId: string) => restored.call({ action: 'claim', teamId: team.id, memberId: full.to, messageId });
    for (const id of [full.id, update.id, inFlight.id, uncertain.id]) await expect(claim(id)).rejects.toThrow(/restore/i);
    expect((await claim(peer.id)).text).toBe(peer.text);
    expect(full.text).toContain(local.text);
    expect(update.text).toEqual(delta);
    const again = relay(roundTrip(restored.brokerState.snapshot()), true);
    expect(again.teams().find(row => row.id === team.id)!.messages).toEqual(restored.teams().find(row => row.id === team.id)!.messages);
    const settle = (messageId: string, target = inFlight.resolvedTarget) => again.call({
      action: 'settle', teamId: team.id, memberId: full.to, messageId,
      outcome: 'accepted', acceptance: 'handled', resolvedTarget: target,
    });
    const late = { action: 'settle', teamId: team.id, memberId: full.to, messageId: uncertain.id, outcome: 'accepted', acceptance: 'queued' };
    await expect(again.call(late)).rejects.toThrow(/recipient/);
    await expect(again.call({ ...late, resolvedTarget: uncertain.resolvedTarget })).rejects.toThrow(/final receipt/);
    await expect(again.call({ ...late, outcome: 'unknown', acceptance: undefined, resolvedTarget: uncertain.resolvedTarget })).rejects.toThrow(/final receipt/);
    await expect(settle(full.id, { ...inFlight.resolvedTarget, nativeSessionId: 'wrong' })).rejects.toThrow(/recipient/);
    for (const id of [full.id, inFlight.id]) {
      await expect(settle(id)).resolves.toMatchObject({ id, status: 'accepted' });
      await expect(settle(id)).resolves.toMatchObject({ id, status: 'accepted' });
    }
    const third = relay(roundTrip(again.brokerState.snapshot()), true);
    const saved = third.teams().find(row => row.id === team.id)!;
    expect(saved.messages.find(row => row.id === update.id)).toMatchObject({ status: 'canceled' });
    for (const id of [full.id, inFlight.id]) {
      expect(saved.deliveryReceipts?.filter(row => row.id === id)).toEqual([expect.objectContaining({ acceptance: 'handled' })]);
      await expect(third.call({ action: 'claim', teamId: team.id, memberId: full.to, messageId: id })).rejects.toThrow(/settled/);
    }
  });

  it.each(['count', 'bytes'])('keeps restore evidence out of the active %s budget across control, recovery and retries', async limit => {
    const fact = { id: 'f00000001', text: 'Maps only.', at: 1 };
    const base = relay(tenant('owner', { about: [fact], skills: [] }).broker, true);
    await base.call({ action: 'bot_enablement' });
    const backup = roundTrip(base.brokerState.snapshot());
    backup.library!.about[0]!.via = 'review';
    const team = backup.teams!.find(row => row.inbox?.botId === botId(1))!;
    Object.assign(team.members[0]!, { creation: 'ready', activity: 'idle', nativeSessionId: 's0' });
    const full = team.messages[0]!;
    const frame = standingUpdateText('About the person:\n+ ' + fact.id + ' · ' + fact.text);
    team.messages = Array.from({ length: limit === 'count' ? 200 : 9 }, (_, i) =>
      ({ ...full, id: 'hold-' + i, text: frame + '\n' + (limit === 'bytes' ? 'x'.repeat(14000) : '') }));
    if (limit === 'bytes') team.messages[8]!.text += 'y'.repeat(128 * 1024 - teamMessageBudgetBytes(team));
    expect(teamMessageBudgetBytes(team)).toBeLessThanOrEqual(128 * 1024);
    expect(validSavedTeam(team)).toBe(true);
    const restored = relay(backup, true);
    const send = { action: 'message_assistant', owner: { providerId: 'codex', nativeSessionId: 's1' },
      to: 'Chief', operationId: 'delivery', text: 'Ordinary input.' + 'z'.repeat(500) };
    await expect(restored.call(send)).resolves.toMatchObject({ outcome: 'delivered' });
    await expect(restored.act({ action: 'pause_bot', botId: botId(1) })).resolves.toMatchObject({ state: 'paused' });
    await restored.act({ action: 'resume_bot', botId: botId(1) });
    const next = relay(roundTrip(restored.brokerState.snapshot()), true);
    const poll = (await next.call({ action: 'poll' }) as Team[]).find(row => row.id === team.id)!;
    expect(isTeam(poll)).toBe(true);
    const ordinary = poll.messages.find(row => row.text.includes('Ordinary input.'))!;
    const seat = { teamId: team.id, memberId: full.to };
    await expect(next.call({ ...seat, action: 'claim', messageId: ordinary.id })).resolves.toMatchObject({ status: 'dispatching' });
    await expect(next.call(send)).resolves.toMatchObject({ outcome: 'duplicate' });
    const last = team.messages.at(-1)!.id;
    await expect(next.call({ ...seat, action: 'claim', messageId: last })).rejects.toThrow(/restore/i);
    const settle = { ...seat, action: 'settle', messageId: last, resolvedTarget: { controllerId: 'mac', providerId: 'codex', nativeSessionId: 's0' },
      outcome: 'accepted', acceptance: 'handled' };
    await expect(next.call(settle)).resolves.toMatchObject({ id: last, status: 'accepted' });
    const again = relay(roundTrip(next.brokerState.snapshot()), true);
    await expect(again.call(settle)).resolves.toMatchObject({ id: last, status: 'accepted' });
    await expect(again.call({ ...seat, action: 'claim', messageId: last })).rejects.toThrow(/settled/);
  });

  it('bounds restore overflow and rejects duplicate, malformed or extra active entries outside the first page', async () => {
    const base = relay(tenant('owner', { about: [{ id: 'f00000001', text: 'Metric.', at: 1 }], skills: [] }).broker, true);
    await base.call({ action: 'bot_enablement' });
    const team = roundTrip(base.brokerState.snapshot()).teams![0]!;
    Object.assign(team.members[0]!, { creation: 'ready', activity: 'idle', nativeSessionId: 's0' });
    const original = { ...team.messages[0]!, text: 'ordinary' };
    const held = { ...original, status: 'canceled' as const, error: RESTORE_DELIVERY_HOLD };
    const active = Array.from({ length: 200 }, (_, i) => ({ ...original, id: 'active-' + i }));
    const holds = Array.from({ length: 200 }, (_, i) => ({ ...held, id: 'held-' + i }));
    team.messages = [...active, ...holds];
    expect(validSavedTeam(team)).toBe(true);
    expect(teamMessageBudgetBytes(team)).toBe(teamMessageBudgetBytes({ ...team, messages: active }));
    expect(() => assertTeamQueueCapacity(team, original)).toThrow(/capacity/);
    for (const extra of [original, { ...held, id: active[0]!.id }, { ...held, to: 'absent' }, { ...held, error: 'other' }]) {
      expect(validSavedTeam({ ...team, messages: [...team.messages, extra] })).toBe(false);
    }
    expect(validSavedTeam({ ...team, messages: [...active, ...holds.map(row => ({ ...row, text: 'x'.repeat(12000) }))] })).toBe(false);
    const restored = relay({ ...base.brokerState.snapshot(), teams: [team] }, true);
    const read = await restored.call({ action: 'read', teamId: team.id, memberId: original.to });
    expect(read.messages).toEqual(active);
    expect(read.receipts.map((row: { id: string }) => row.id)).toEqual(holds.map(row => row.id));
    expect(read.receipts.every((row: object) => !('text' in row))).toBe(true);
  });

  it('withholds a quarantined offline inbox without removing its ordinary messages or rewriting the backup', async () => {
    const fact = { id: 'f00000001', text: 'Only maps.', at: 1 };
    const base = relay(tenant('owner', { about: [fact], skills: [] }).broker, true);
    await base.call({ action: 'bot_enablement' });
    const backup = roundTrip(base.brokerState.snapshot());
    backup.library!.about[0]!.via = 'review';
    const team = backup.teams![0]!;
    Object.assign(team.members[0]!, { creation: 'ready', activity: 'idle' });
    team.messages.push({ ...team.messages[0]!, id: 'ordinary', text: 'Only maps.' });
    Object.assign(team.inbox!, { futureField: true });
    const restored = relay(backup, true);
    expect((await restored.call({ action: 'poll' }) as Team[]).some(item => item.id === team.id)).toBe(false);
    expect(restored.teams().find(item => item.id === team.id)).toEqual(team);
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
