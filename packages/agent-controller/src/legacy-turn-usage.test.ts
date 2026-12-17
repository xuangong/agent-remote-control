import { mkdir, readFile, rename, rmdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { AgentTurnCounter } from '@orchardworks/agent-provider-sdk';
import { TeamRuntime } from './team.js';
import { botsHarness } from './test-utils/bots-harness.js';
import { recoverUsage, reportIdentity } from './turn-counters.js';

const first = { id: 'a', tokens: 1234, parts: { input: 900, cachedInput: 100, cacheCreation: 200, output: 34 } };
const second = { id: 'b', tokens: 1801, parts: { input: 1400, cachedInput: 100, cacheCreation: 200, output: 101 } };
const owner = { providerId: 'codex', nativeSessionId: 'worker', title: 'Chief' };
const create = { action: 'create_sub_session' as const, owner, name: 'Check', operationId: 'a', prompt: 'Check.', goal: { objective: 'Verify.' } };

it.each(['verified', 'missing', 'rollback', 'reset', 'write', 'known'])('recovers a legacy worker independently of other seats (%s)', async mode => {
  const sent: number[] = [], notices: string[] = [];
  let history: AgentTurnCounter[] | undefined = [first];
  let runtime = TeamRuntime;
  const h = await botsHarness({ tasks: true, runtime: () => runtime, turnCounters: async () => history, intercept: async (call, forward) => {
    if (call.action === 'sub_turn_end') sent.push(call.tokens!);
    if (call.action === 'sub_update' && call.notice === 'blocked') notices.push(call.currentStep!);
    return forward(call);
  } });
  try {
    await h.host(create);
    await h.runtime.tick();
    const ref = h.ref('codex', h.created[0]!.id), seat = h.runtime.workerSeat(ref)!;
    const file = join(h.teamDirectory, 'seats.json'), proof = join(h.teamDirectory, 'usage-reconciliation.json');
    const records = async () => JSON.parse(await readFile(file, 'utf8'));
    const worker = (rows: any[]) => rows.find(r => r.seat.teamId === seat.teamId && r.seat.member.id === seat.memberId);
    const send = (turn: AgentTurnCounter) => h.runtime.reportTurn({ action: 'sub_turn_end', ...seat,
      reportId: reportIdentity(seat.teamId, seat.memberId, 'codex', ref.nativeSessionId, turn.id),
      outcome: 'finished', tokens: turn.tokens, usage: { model: 'gpt-5', ...turn.parts }, text: 'Same text' },
      { id: turn.id, session: ref.nativeSessionId, cumulative: { tokens: turn.tokens, parts: turn.parts } });
    // A historical, ID-less terminal already settled on the Relay.
    await h.host({ action: 'sub_turn_end', ...seat, outcome: 'finished', tokens: first.tokens, usage: { model: 'gpt-5', ...first.parts }, text: 'Same text' });
    await h.runtime.tick();
    await h.runtime.close();
    const old = await records(), original = worker(old);
    delete original.usageSession;
    if (mode === 'known') original.reportedTurns = [reportIdentity(seat.teamId, seat.memberId, 'codex', ref.nativeSessionId, first.id)];
    const binding = [ref.controllerId, original.seat.member.hostId, seat.teamId, seat.memberId, 'codex', ref.nativeSessionId];
    const attest = () => writeFile(proof, JSON.stringify({ version: 1, seats: [{ binding, turns: [{ ...first, chainTokens: 1234, unattendedTokens: 1234 }] }] }));
    await writeFile(file, JSON.stringify(old));
    const deliveries = structuredClone(h.sessions.get(ref.nativeSessionId)!.deliveries);
    if (mode !== 'missing' && mode !== 'known') await attest();
    await h.restart();
    if (mode === 'missing') {
      await h.host({ action: 'send_to_sub_session', owner, subSessionId: 'Check', operationId: 'msg', title: 'More', text: 'Preserve me' });
      await h.host({ ...create, name: 'Other', operationId: 'other', prompt: 'Independent.' });
      await h.runtime.tick();
      await vi.waitFor(() => expect(notices).toHaveLength(1), { interval: 2, timeout: 200 });
      expect(h.sessions.get(h.created[1]!.id)!.deliveries).toHaveLength(1);
      expect(h.sessions.get(ref.nativeSessionId)!.deliveries).toEqual(deliveries);
      expect(worker(await records()).counter).toBeUndefined();
      await attest();
      const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 31_000);
      try { await h.runtime.tick(); } finally { clock.mockRestore(); }
    }
    if (mode === 'rollback') {
      // A newer terminal arrived before reconciliation. Keep the FIFO and replay both after reopening.
      history = [first, second];
      await send(first); await send(second);
      const peer = process.env.ARC_ACCOUNTING_PEER;
      if (peer) {
        runtime = (await import(/* @vite-ignore */ join(peer, 'packages/agent-controller/src/team.ts'))).TeamRuntime;
        expect(runtime).not.toBe(TeamRuntime);
      }
      await h.restart();
      expect(h.runtime).toBeInstanceOf(runtime);
    }
    if (mode === 'write') {
      await rename(file, file + '.old');
      await mkdir(file);
      await h.runtime.tick();
      await vi.waitFor(() => expect(notices).toHaveLength(1), { interval: 2, timeout: 200 });
      expect(sent).toEqual([]);
      await rmdir(file);
      await rename(file + '.old', file);
      await h.restart();
    }
    await h.runtime.tick();
    await vi.waitFor(async () => expect(worker(await records()).counter?.tokens).toBe(mode === 'rollback' ? 1801 : 1234), { interval: 2, timeout: 250 });
    await h.runtime.tick();
    if (mode === 'missing') expect(h.sessions.get(ref.nativeSessionId)!.deliveries.filter(item => item.text.includes('Preserve me'))).toHaveLength(1);
    expect(h.runtime.workerSeat(ref)).toEqual(seat);
    expect(worker(await records()).seat).toEqual(original.seat);
    if (mode === 'reset') {
      history = [first, { ...second, tokens: 20, parts: { input: 10, output: 10, cacheCreation: 0, cachedInput: 0 } }];
      await send(history[1]!); await h.runtime.tick();
      await vi.waitFor(() => expect(notices).toHaveLength(1), { interval: 2, timeout: 200 });
      expect(sent).toEqual([]);
      expect(worker(await records()).counter.tokens).toBe(1234);
      history = [first, second]; await h.restart(); await h.runtime.tick();
      await vi.waitFor(async () => expect(worker(await records()).counter.tokens).toBe(1801), { interval: 2, timeout: 250 });
      await h.runtime.tick();
    }
    await Promise.all([send(first), send(second), send(second)]);
    runtime = TeamRuntime;
    await h.restart(); await h.runtime.tick(); await send(first);
    expect(sent).toEqual([567]);
    expect(h.broker.unattended.usageOf().today).toMatchObject({ tokens: 1801, turns: 2 });
    expect(h.broker.unattended.usageOf().today.usd).toBeCloseTo((1600 * 1.25 + 100 * 0.125 + 101 * 10) / 1e6, 10);
    expect(h.broker.chains.list().find(c => c.cause === 'goal')).toMatchObject({ turns: 2, usage: { tokens: 1801 } });
  } finally { await h.close(); }
});

it('does not infer acceptance from an account total or one ledger alone', async () => {
  const h = await botsHarness({ tasks: true });
  try {
    await h.host(create);
    const [record] = JSON.parse(await readFile(join(h.teamDirectory, 'seats.json'), 'utf8'));
    const { seat } = record, m = seat.member;
    const binding = ['controller', m.hostId, seat.teamId, m.id, m.providerId, m.nativeSessionId];
    const row = { ...first, chainTokens: 1234, unattendedTokens: 1234 };
    for (const turns of [[{ ...row, chainTokens: 0 }], [{ ...row, unattendedTokens: 0 }], [{ ...row, id: 'foreign' }],
      [{ ...row, parts: { ...row.parts, input: 0 } }], [{ tokens: 1234 }]]) {
      await writeFile(join(h.teamDirectory, 'usage-reconciliation.json'), JSON.stringify({ version: 1, seats: [{ binding, turns }] }));
      await expect(recoverUsage(h.teamDirectory, 'controller', seat, [first], [], [])).resolves.toBeUndefined();
    }
  } finally { await h.close(); }
});
