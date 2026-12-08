import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { parseTaskInputs, type WindowGroup } from '@orchardworks/agent-remote-protocol';
import { TeamBroker } from './teams.js';
import type { SavedTeam } from './team-delivery.js';
import { committed, detached } from './drafts.js';

// Event routines by source (coordination gaps design 6): GitHub deliveries, signed calls, and runs that end quietly unless they wake the bot.
const chief = 'b_' + '1'.repeat(32);
const group = () => ({ window: { id: 'g', title: 'g', revision: 1, views: [{ id: 'v1', placement: 'primary', binding: { hostId: 'mac', providerId: 'claude', nativeSessionId: 'chief', title: 'chief' } }] },
  bots: { rank: 'm', members: { v1: { botId: chief, name: 'Chief' } } } }) as unknown as WindowGroup;
const hmac = (key: string, text: string) => 'sha256=' + createHmac('sha256', key).update(text).digest('hex');

function fixture() {
  let state: SavedTeam[] = [], now = 1_765_000_000_000, workers = 0;
  const timers = new Map<number, { at: number; run: () => void }>(); let next = 0;
  const scheduler = { setTimeout: (run: () => void, delayMs: number) => { timers.set(++next, { at: now + delayMs, run }); return next; }, clearTimeout: (id: unknown) => { timers.delete(id as number); } };
  const fire = async () => { for (const [id, timer] of [...timers]) if (timer.at <= now) { timers.delete(id); timer.run(); } for (let i = 0; i < 6; i++) await new Promise(resolve => setTimeout(resolve, 0)); };
  const broker = new TeamBroker({ scheduler,
    resolveSession: (hostId, providerId, nativeSessionId) => ({ controllerId: hostId, providerId, nativeSessionId }),
    read: () => state, now: () => now, assertHost: () => {},
    change: async update => { let result: unknown; state = committed.produce(state, draft => { result = structuredClone(detached(update(draft))); }); return result as never; },
    createSeat: async (_, seat) => ({ ...seat.member, creation: 'ready', activity: 'idle', cwd: '/repo', ...(seat.member.nativeSessionId ? {} : { nativeSessionId: `worker-${++workers}` }) }),
    tasks: { capable: () => true, assertHost: () => {} },
    assistants: { groups: () => [group()], capable: () => true },
  });
  const set = (schedule: Record<string, unknown>) => broker.chainAction({ action: 'routine_set', botId: chief, name: 'CI', schedule: { kind: 'event', ...schedule }, prompt: 'Look at it.' } as never) as Promise<{ hook?: { token: string; signing?: string } }>;
  const subs = () => state.filter(team => team.task);
  const inbox = () => state.find(team => team.inbox?.botId === chief)!;
  return { broker, set, subs, inbox, fire, state: () => state, advance: (ms: number) => { now += ms; }, now: () => now };
}
const failedRun = { action: 'completed', repository: { full_name: 'orchard/remote' }, workflow_run: { name: 'CI', head_branch: 'main', head_sha: 'c'.repeat(40), conclusion: 'failure', html_url: 'https://github.com/orchard/remote/actions/runs/1' } };

describe('a GitHub routine', () => {
  it('shows its signing secret once, keeps it sealed, and takes only deliveries GitHub signed with it', async () => {
    const f = fixture();
    const { hook } = await f.set({ source: 'github' });
    expect(hook!.signing).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(JSON.stringify(f.broker.routines(chief))).not.toContain(hook!.signing);
    const body = JSON.stringify(failedRun);
    expect(await f.broker.fireHook(hook!.token, body, { github: 'workflow_run', hubSignature: hmac('wrong', body) })).toEqual({ status: 'unsigned' });
    expect(await f.broker.fireHook(hook!.token, body, { github: 'workflow_run' })).toEqual({ status: 'unsigned' });
    expect(await f.broker.fireHook(hook!.token, body, { github: 'workflow_run', hubSignature: hmac(hook!.signing!, body) })).toEqual({ status: 'accepted', queued: true });
  });

  it('answers a ping and the events it does not watch without a run, and gives a run only the reduced event', async () => {
    const f = fixture();
    const { hook } = await f.set({ source: 'github', on: ['workflow_run'], branches: ['main'] });
    const send = (event: string, value: unknown) => { const body = JSON.stringify(value); return f.broker.fireHook(hook!.token, body, { github: event, hubSignature: hmac(hook!.signing!, body) }); };
    expect(await send('ping', { zen: 'x', repository: { full_name: 'orchard/remote' } })).toMatchObject({ queued: false, reason: 'ping' });
    expect(await send('push', { ref: 'refs/heads/main', before: 'a', after: 'b', repository: { full_name: 'orchard/remote' } })).toMatchObject({ queued: false, reason: 'not watched' });
    expect(await send('workflow_run', { ...failedRun, workflow_run: { ...failedRun.workflow_run, conclusion: 'success' } })).toMatchObject({ queued: false, reason: 'not watched' });
    expect(await send('workflow_run', { ...failedRun, workflow_run: { ...failedRun.workflow_run, head_branch: 'feat/x' } })).toMatchObject({ queued: false });
    expect(f.broker.routines(chief)[0]!.runs).toEqual([]);
    expect(await send('workflow_run', failedRun)).toMatchObject({ queued: true });
    await f.fire();
    const brief = f.subs()[0]!.task!.brief;
    expect(brief).toContain('"conclusion":"failure"');
    expect(brief).toContain('"workflow":"CI"');
    expect(brief).not.toContain('html_url');
  });
});

describe('a signed webhook routine', () => {
  it('takes a call signed over its timestamp and body within five minutes, and nothing else', async () => {
    const f = fixture();
    const { hook } = await f.set({ signed: true });
    const at = String(Math.floor(f.now() / 1000)), body = 'deploy failed';
    expect(await f.broker.fireHook(hook!.token, body)).toEqual({ status: 'unsigned' });
    expect(await f.broker.fireHook(hook!.token, body, { timestamp: at, signature: hmac(hook!.signing!, `${at}.${body}`) })).toEqual({ status: 'accepted', queued: true });
    f.advance(6 * 60_000);
    expect(await f.broker.fireHook(hook!.token, body, { timestamp: at, signature: hmac(hook!.signing!, `${at}.${body}`) })).toEqual({ status: 'unsigned' });
  });
  it('gets a new address with a signing secret when an unsigned routine becomes signed', async () => {
    const f = fixture();
    const first = await f.set({});
    expect(first.hook!.signing).toBeUndefined();
    const signed = await f.set({ signed: true });
    expect(signed.hook!.token).not.toBe(first.hook!.token);
    expect(signed.hook!.signing).toBeDefined();
    expect(await f.broker.fireHook(first.hook!.token, 'x')).toEqual({ status: 'unknown' });
  });
  it('refuses a body over 8 KB from a sender that is not GitHub', async () => {
    const f = fixture();
    const { hook } = await f.set({});
    expect(await f.broker.fireHook(hook!.token, 'x'.repeat(9000))).toEqual({ status: 'too_large' });
  });
});

describe('an event run', () => {
  it('ends quietly: its result reaches no one, and the bot is not woken', async () => {
    const f = fixture();
    const { hook } = await f.set({});
    await f.broker.fireHook(hook!.token, 'nothing to see'); await f.fire();
    const sub = f.subs()[0]!;
    expect(sub.task!.quiet).toBe(true);
    await f.broker.hostCall('mac', { action: 'sub_turn_end', teamId: sub.id, memberId: sub.members[0]!.id, outcome: 'finished', text: 'Nothing needed.' } as never);
    const before = sub.messages.filter(message => message.to === sub.members[1]!.id).map(message => message.text.split('\n')[0]);
    expect(f.state().find(team => team.id === sub.id)!.messages.filter(message => message.to === sub.members[1]!.id).map(message => message.text.split('\n')[0])).toEqual(before);
  });
  it('wakes the bot once, urgently, with its reason and finding, when it calls wake_main', async () => {
    const f = fixture();
    const { hook } = await f.set({});
    await f.broker.fireHook(hook!.token, 'deploy failed'); await f.fire();
    const sub = f.subs()[0]!, owner = { providerId: 'claude', nativeSessionId: sub.members[0]!.nativeSessionId! };
    expect(await f.broker.hostCall('mac', { action: 'wake_main', owner, reason: 'The deploy failed.', text: 'The api service is down since 10:02; roll back 0.3.38.' } as never)).toEqual({ woke: true });
    expect(await f.broker.hostCall('mac', { action: 'wake_main', owner, reason: 'Again.' } as never)).toEqual({ woke: false });
    const woke = f.inbox().messages.filter(message => message.text.startsWith('[Routine "CI"'));
    expect(woke).toHaveLength(1);
    expect(woke[0]!.priority).toBe('urgent');
    expect(parseTaskInputs(woke[0]!.text)).toEqual([expect.objectContaining({ kind: 'routine', name: 'CI', detail: 'event run 1 · woke' })]);
    expect(woke[0]!.text).toContain('roll back 0.3.38');
    expect(f.broker.routines(chief)[0]!.runs[0]).toMatchObject({ outcome: 'woke', reason: 'The deploy failed.' });
  });
});
