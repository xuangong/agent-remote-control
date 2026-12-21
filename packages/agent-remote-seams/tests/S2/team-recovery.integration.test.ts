import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { TeamBroker, type SavedTeam } from '@orchardworks/agent-relay-core/testing';
import { TeamRuntime, handoffRequest, ref, successionHostFixture, type TeamRuntimeAccess } from '@orchardworks/agent-remote-controller/succession-host-testing';
import { snapshot } from '@orchardworks/agent-remote-fixtures';
import { RESTORE_DELIVERY_HOLD, type TeamSeat } from '@orchardworks/agent-remote-protocol';
import { localObservation } from '../../../../scripts/team-owner-observation.mjs';

const recipient = handoffRequest.from;
const address = { teamId: 'team', memberId: 'bot', messageId: 'original' };

// The Controller stopped after recording dispatch. The restored Relay holds the same ID for verification.
async function recovery(resident: boolean, target = recipient) {
  const directory = await mkdtemp(join(tmpdir(), 'team-recovery-'));
  const session = { hostId: 'host', providerId: recipient.providerId, nativeSessionId: recipient.nativeSessionId };
  const seat: TeamSeat = {
    teamId: address.teamId, source: { ...session, title: 'Work' }, inbox: { botId: `b_${'0'.repeat(32)}` },
    member: { ...session, id: address.memberId, name: 'Worker', role: 'requester', responsibility: '',
      creation: 'ready', activity: 'idle', summary: '', updatedAt: 1, cwd: directory },
  };
  const text = 'Deliver once';
  let state: SavedTeam[] = [{
    id: seat.teamId, operationId: 'inbox', revision: 1, source: seat.source, inbox: seat.inbox,
    title: 'Worker', status: 'active', createdAt: 1, updatedAt: 1, members: [seat.member],
    messages: [{ id: address.messageId, from: address.memberId, to: address.memberId, text, createdAt: 1,
      status: 'canceled', error: RESTORE_DELIVERY_HOLD, resolvedTarget: target }],
  }];
  const broker = new TeamBroker({
    read: () => state, now: () => 100, assertHost() {}, resolveSession: (_host, _provider, id) => ref(id),
    tasks: { capable: () => true, assertHost() {} }, assistants: { groups: () => [], capable: () => true },
    async change(update) {
      const draft = structuredClone(state), result = structuredClone(update(draft));
      state = draft;
      return result;
    },
    async createSeat() { throw new Error('Unexpected seat creation'); },
  });
  const live = snapshot('idle', recipient.nativeSessionId);
  live.providerId = recipient.providerId;
  Object.assign(live.runtimeInfo, { providerId: recipient.providerId, sessionId: recipient.nativeSessionId, cwd: directory });
  const acquire = vi.fn(async () => { throw new Error('Unexpected session acquisition'); });
  const execute = vi.fn(async () => { throw new Error('Unexpected dispatch'); });
  const access: TeamRuntimeAccess = {
    controllerId: recipient.controllerId, available: () => true, supportedProviders: () => [recipient.providerId], tasks: () => true,
    sessionRouting: { resolve: anchor => ({ anchor, target: anchor, operationIds: [] }), assertCurrent() {} },
    resident: () => resident, liveSnapshot: () => resident ? live : undefined,
    async create() { throw new Error('Unexpected session creation'); }, acquire, execute,
  };
  const request = (call: Parameters<TeamBroker['hostCall']>[1]) => broker.hostCall(session.hostId, call);
  const claims: string[] = [];
  const open = () => new TeamRuntime(directory, access, call => {
    if (call.action === 'claim') claims.push(call.messageId);
    return request(call);
  }, 1_000_000);
  await writeFile(join(directory, 'seats.json'), JSON.stringify([{
    seat, creation: 'ready', createdAt: 1, receipts: { [address.messageId]: { text, status: 'dispatching', resolvedTarget: recipient } },
  }]));
  let runtime = open();
  try { await runtime.ready; }
  catch (error) { await runtime.close(); await rm(directory, { recursive: true, force: true }); throw error; }
  return {
    directory, runtime, claims, acquire, execute,
    async reopen() { runtime = open(); await runtime.ready; return runtime; },
    async close() { await runtime.close(); await rm(directory, { recursive: true, force: true }); },
    confirm: () => request({ action: 'settle', ...address, resolvedTarget: target, outcome: 'accepted', acceptance: 'handled' }),
    read: () => request({ action: 'read', teamId: seat.teamId, memberId: seat.member.id }),
  };
}

it.each([true, false])('the owner needs the first recovery poll and a live idle snapshot (resident %s)', async resident => {
  const f = await recovery(resident);
  try {
    const before = f.runtime.maintenanceStatus();
    expect(before.seats[0]).toMatchObject({ unsettled: true, live: resident ? { active: false, pending: 0 } : null });
    const first = localObservation(before);
    expect(first.members).toHaveLength(1);
    expect(first.isolated).toEqual(first.members);
    await f.runtime.tick();
    const after = f.runtime.maintenanceStatus();
    expect(after.seats[0]).toMatchObject({ unsettled: false, live: resident ? { active: false, pending: 0 } : null });
    expect(localObservation(after)).toMatchObject({ members: first.members, isolated: resident ? [] : first.members });
    expect(f.runtime.hasUnsettledRecipient(recipient)).toBe(true);
    expect(f.acquire).not.toHaveBeenCalled();
    expect(f.execute).not.toHaveBeenCalled();
    expect(f.claims).toEqual([]);
  } finally { await f.close(); }
});

// Start the Host on the polling Controller's seat files without allowing a new poll to mask a missing save.
async function prepareOnSavedSeat(teamDirectory: string) {
  const f = await successionHostFixture({ teamDirectory });
  try {
    expect(await f.host.teamStatus()).toMatchObject({ seats: [{ teamId: address.teamId, memberId: address.memberId }] });
    const result = await f.control('prepare', handoffRequest);
    expect(result.status).toBe(200);
    expect(f.teamRequests.filter(call => call.action === 'poll' || call.action === 'claim')).toEqual([]);
    expect(f.sessions.has(recipient.nativeSessionId)).toBe(true);
    if (f.creates()) expect(f.sessions.has('B')).toBe(true);
    for (const [id, session] of f.sessions) expect(session.sent, id).toEqual([]);
    return { ...result.payload, creates: f.creates() };
  } finally { await f.close(); }
}

it.each([true, false])('only a persisted terminal receipt for the same recipient releases succession (matches %s)', async matches => {
  const target = matches ? recipient : ref('other');
  const f = await recovery(true, target);
  try {
    await f.runtime.tick();
    expect(f.runtime.hasUnsettledRecipient(recipient)).toBe(true);
    expect(f.runtime.maintenanceStatus().seats[0]).toMatchObject({ unsettled: !matches });
    await f.runtime.close();
    const blocked = { phase: 'rejected', failureCode: 'succession_delivery_unresolved', creates: 0 };
    expect(await prepareOnSavedSeat(f.directory)).toMatchObject(blocked);

    const polling = await f.reopen();
    await f.confirm();
    expect(await f.read()).toMatchObject({ receipts: [{
      id: address.messageId, status: 'accepted', acceptance: 'handled', resolvedTarget: target,
    }] });
    expect(polling.hasUnsettledRecipient(recipient)).toBe(true);
    await polling.tick();
    expect(polling.hasUnsettledRecipient(recipient)).toBe(!matches);
    await polling.close();
    // Restore can map dispatching to unknown in memory without rewriting the saved seat.
    const saved = JSON.parse(await readFile(join(f.directory, 'seats.json'), 'utf8'));
    expect(saved).toMatchObject([{
      seat: { teamId: address.teamId, member: { id: address.memberId } },
      receipts: { [address.messageId]: {
        resolvedTarget: recipient,
        ...(matches ? { status: 'accepted', acceptance: 'handled' } : { status: expect.stringMatching(/^(dispatching|unknown)$/) }),
      } },
    }]);
    expect(await prepareOnSavedSeat(f.directory)).toMatchObject(matches ? { phase: 'ready', creates: 1 } : blocked);
    const restarted = await f.reopen();
    expect(restarted.hasUnsettledRecipient(recipient)).toBe(!matches);
    await restarted.tick();
    expect(f.claims).toEqual([]);
    expect(f.acquire).not.toHaveBeenCalled();
    expect(f.execute).not.toHaveBeenCalled();
  } finally { await f.close(); }
});
