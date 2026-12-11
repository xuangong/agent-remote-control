import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { SessionRequestSummary } from '@orchardworks/agent-remote-protocol';
import { observeWait } from '@orchardworks/agent-provider-sdk';
import { createObservability, sessionRefOf, type IncidentFactSource } from './observability.js';
import { runStage } from './request-scope.js';
import type { WatchdogTimer } from './watchdog.js';

const dirs: string[] = [];
const cleanups: Array<() => void> = [];
afterEach(async () => { cleanups.splice(0).forEach(run => run()); await settle();
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true, maxRetries: 5 }))); });
function settle() { return pause(); }
const pause = () => new Promise(resolve => setTimeout(resolve, 20));

async function fixture(facts?: IncidentFactSource) {
  const dir = await mkdtemp(join(tmpdir(), 'obs-')); dirs.push(dir);
  let t = 1_796_300_000_000; let tick: (() => void) | undefined; const summaries: SessionRequestSummary[] = [];
  const timer: WatchdogTimer = { every(callback) { tick = callback; return () => { tick = undefined; }; } };
  const obs = createObservability({ stateDir: dir, controllerVersion: '0.3.26', now: () => t, timer, facts, emit: summary => { summaries.push(summary); },
    machine: () => ({ loadAverage: [1, 1, 1], freeMemoryRatio: 0.3, controllerRssBytes: 5 }) });
  cleanups.push(() => obs.dispose());
  return { obs, summaries, advance: (ms: number) => { t += ms; tick?.(); }, dir };
}
const ok = () => ({ ok: true });

describe('observability', () => {
  it('emits one summary per request with the stage durations, outcome and a precise code (B1)', async () => {
    const f = await fixture();
    const nativeSessionId = 'native-session-uuid';
    await f.obs.observeRequest({ requestId: 'req-1', operation: 'session_attach', providerId: 'claude', nativeSessionId }, async () => {
      await runStage('start', async () => { f.advance(300); });
    }, ok);
    await expect(f.obs.observeRequest({ requestId: 'req-2', operation: 'session_attach', nativeSessionId }, () => runStage('start', async () => { f.advance(50); throw new Error('boom'); }),
      outcome => ({ ok: false, code: 'resume_rejected', stage: 'error' in outcome ? 'start' : undefined }))).rejects.toThrow('boom');
    expect(f.summaries.map(summary => [summary.event, summary.requestId, summary.outcome, summary.code, summary.totalMs])).toEqual([
      ['session_open_completed', 'req-1', 'ok', undefined, 300], ['session_open_completed', 'req-2', 'failed', 'resume_rejected', 50]]);
    expect(f.summaries[0]!.stages).toEqual([{ name: 'start', startedAtMs: 0, durationMs: 300, outcome: 'ok' }]);
    expect(f.summaries[0]!.sessionRef).toBe(sessionRefOf(nativeSessionId));
    expect(JSON.stringify(f.summaries)).not.toContain(nativeSessionId);
  });
  it('captures an incident for a failed open with its stage and code, without delaying the answer (B1, B2)', async () => {
    const f = await fixture({ session: () => new Promise(() => undefined) });
    const started = Date.now();
    await expect(f.obs.observeRequest({ requestId: 'req-3', operation: 'session_attach', providerId: 'claude', nativeSessionId: 'n1' },
      () => runStage('close', async () => { throw new Error('stuck'); }), () => ({ ok: false, code: 'close_timeout', stage: 'close' }))).rejects.toThrow('stuck');
    expect(Date.now() - started).toBeLessThan(500);
    expect(await f.obs.store.list()).toEqual([]);
  });
  it('names the wait a hung request is still on, once, and leaves the request running (B3)', async () => {
    const f = await fixture({ session: () => ({ handoff: 'none', releasing: true, pendingInteractionIds: ['q-1'] }) });
    let release!: () => void;
    const hung = f.obs.observeRequest({ requestId: 'req-hang', operation: 'session_attach', providerId: 'claude', nativeSessionId: 'n2' }, () => runStage('start',
      () => observeWait('resume', new Promise<void>(resolve => { release = resolve; }), { ref: sessionRefOf('n2'), deadlineMs: 15_000 })), ok);
    f.advance(19_999); await settle(); expect(await f.obs.store.list()).toEqual([]);
    f.advance(1); f.advance(30_000);
    for (let index = 0; index < 50 && !(await f.obs.store.list()).length; index++) await settle();
    const [row] = await f.obs.store.list();
    expect(await f.obs.store.list()).toHaveLength(1);
    const incident = (await f.obs.store.read(row!.id))!;
    expect(incident).toMatchObject({ trigger: 'hang', code: 'open_hung', requestId: 'req-hang', stoppedAt: 'start', session: { releasing: true, pendingInteractionIds: ['q-1'] } });
    expect(incident.pendingWaits).toMatchObject([{ label: 'resume', deadlineMs: 15_000, overdue: true }]);
    expect(incident.stages[0]).toMatchObject({ name: 'start', outcome: 'pending' });
    release(); await hung;
    expect(f.summaries.at(-1)).toMatchObject({ requestId: 'req-hang', outcome: 'ok', hang: true });
    expect((await f.obs.store.stats()).hangs).toBe(1);
  });
  it('records an open that never started the native session as a warm hit, and one that did as cold', async () => {
    const f = await fixture();
    await f.obs.observeRequest({ requestId: 'req-warm', operation: 'session_attach', nativeSessionId: 'n9' }, async () => 'ok', () => ({ ok: true }));
    await f.obs.observeRequest({ requestId: 'req-cold', operation: 'session_attach', nativeSessionId: 'n9' }, async () => { await runStage('open', async () => undefined); return 'ok'; }, () => ({ ok: true }));
    for (let index = 0; index < 50 && (await f.obs.store.stats()).opens < 2; index++) await settle();
    expect(await f.obs.store.stats()).toMatchObject({ opens: 2, warmHits: 1, warmHitRate: 0.5 });
  });
  it('captures a warm resume that failed until its cap as one incident naming the session, never its content', async () => {
    const f = await fixture();
    f.obs.captureWarmFailed({ sessionRef: 'dd44', providerId: 'claude', nativeSessionId: 'n1' });
    for (let index = 0; index < 50 && !(await f.obs.store.list()).length; index++) await settle();
    const [row] = await f.obs.store.list();
    expect(row).toMatchObject({ trigger: 'warm_failed', code: 'warm_resume_failed', providerId: 'claude', sessionRef: 'dd44' });
  });
  it('holds no content in a captured record whatever a fact source returns (B2, R1)', async () => {
    const leaky = { session: () => ({ pendingInteractionIds: [], prompt: 'PRIVATE PROMPT', env: { TOKEN: 'abc' } }),
      nativeProcess: async () => ({ nativeProcess: { alive: false, exitCode: 1, children: [], args: ['--api-key', 'sk-9'] } }) } as unknown as IncidentFactSource;
    const f = await fixture(leaky);
    await expect(f.obs.observeRequest({ requestId: 'req-4', operation: 'send', nativeSessionId: 'n3' }, async () => { throw new Error('the model said: SECRET REPLY'); },
      () => ({ ok: false, code: 'native_exited' }))).rejects.toThrow();
    for (let index = 0; index < 50 && !(await f.obs.store.list()).length; index++) await settle();
    const [row] = await f.obs.store.list();
    const text = JSON.stringify(await f.obs.store.read(row!.id));
    for (const leaked of ['PRIVATE PROMPT', 'TOKEN', 'abc', 'sk-9', 'api-key', 'SECRET REPLY']) expect(text).not.toContain(leaked);
    expect(row).toMatchObject({ trigger: 'send_failed', code: 'native_exited' });
  });
  it('captures a refused choice for a chain with its code, its cause and whether a chain was found, and nothing of the request', async () => {
    const f = await fixture();
    f.obs.captureApprovalRefused({ providerId: 'claude', nativeSessionId: 'native-session-uuid' }, { code: 'chain_unknown', cause: 'framed', chainFound: false });
    for (let index = 0; index < 50 && !(await f.obs.store.list()).length; index++) await settle();
    const [row] = await f.obs.store.list();
    expect(row).toMatchObject({ trigger: 'approval_refused', code: 'chain_unknown', providerId: 'claude', sessionRef: sessionRefOf('native-session-uuid') });
    const record = await f.obs.store.read(row!.id);
    expect(record).toMatchObject({ approval: { cause: 'framed', chainFound: false } });
    expect(JSON.stringify(record)).not.toContain('native-session-uuid');
  });
  it('captures a runtime ended by force, with the waits still pending for its session and the machine load', async () => {
    const f = await fixture();
    void f.obs.waits.observe('dispose', new Promise(() => {}), { ref: sessionRefOf('native-session-uuid'), deadlineMs: 5000 });
    f.obs.captureDisposeForced({ providerId: 'claude', nativeSessionId: 'native-session-uuid', sessionRef: sessionRefOf('native-session-uuid') });
    for (let index = 0; index < 50 && !(await f.obs.store.list()).length; index++) await settle();
    const [row] = await f.obs.store.list();
    expect(row).toMatchObject({ trigger: 'dispose_forced', code: 'dispose_forced', providerId: 'claude' });
    expect(await f.obs.store.read(row!.id)).toMatchObject({ pendingWaits: [{ label: 'dispose' }], machine: { loadAverage: expect.any(Array) } });
  });
  it('captures repeated uplink drops as one host_flapping record with the counts by reason and the recent drops', async () => {
    const f = await fixture();
    f.obs.noteUplinkDisconnect('registration_timeout'); f.obs.noteUplinkDisconnect('heartbeat_timeout');
    f.obs.captureHostFlapping({ windowMs: 600_000, drops: 5, byReason: [{ reason: 'registration_timeout', count: 3 }, { reason: 'heartbeat_timeout', count: 2 }], eventLoopLagMs: 8400, previousConnectionMs: 61_000 });
    for (let index = 0; index < 50 && !(await f.obs.store.list()).length; index++) await settle();
    const [row] = await f.obs.store.list();
    expect(row).toMatchObject({ trigger: 'host_flapping', code: 'host_flapping' });
    expect(await f.obs.store.read(row!.id)).toMatchObject({ flapping: { drops: 5, eventLoopLagMs: 8400, byReason: [{ reason: 'registration_timeout', count: 3 }, expect.anything()] },
      uplinkDisconnects: [{ reason: 'registration_timeout' }, { reason: 'heartbeat_timeout' }] });
  });
  it('captures an unexpected native exit and a manual report, and answers a report of a captured request with that record (B4)', async () => {
    const f = await fixture();
    f.obs.noteUplinkDisconnect('heartbeat_timeout');
    f.obs.captureNativeExit({ sessionRef: 'aa11', providerId: 'claude' });
    for (let index = 0; index < 50 && !(await f.obs.store.list()).length; index++) await settle();
    const [exit] = await f.obs.store.list();
    expect(exit).toMatchObject({ trigger: 'native_exit', code: 'native_exited' });
    expect(await f.obs.store.read(exit!.id)).toMatchObject({ uplinkDisconnects: [{ reason: 'heartbeat_timeout' }] });
    const report = (body: unknown) => f.obs.control({ method: 'POST', path: '/remote/incidents', body: JSON.stringify(body) })!;
    const first = await report({ requestId: 'req-ui-1', sessionRef: 'cc33' });
    expect(first.status).toBe(200); expect(JSON.parse(first.body)).toMatchObject({ trigger: 'manual', code: 'reported', requestId: 'req-ui-1' });
    const again = await report({ requestId: 'req-ui-1' });
    expect(JSON.parse(again.body).id).toBe(JSON.parse(first.body).id);
    expect((await report({ requestId: 'bad id', extra: 1 })).status).toBe(400);
  });
  it('captures a refused answer to a request that waits for the person with what the page and the session each held (B4)', async () => {
    const f = await fixture({ session: target => ({ pendingInteractionIds: ['approval-1'], claimedInteractionIds: target.agentId === 'agent-1' ? ['approval-1'] : [] }) });
    const report = (body: unknown) => f.obs.control({ method: 'POST', path: '/remote/incidents', body: JSON.stringify(body) })!;
    const interaction = { interactionId: 'approval-1', refusedBy: 'controller', pageHeld: ['approval-1'], shown: true };
    const answered = await report({ requestId: 'req-ui-2', sessionRef: 'cc33', agentId: 'agent-1', interaction });
    expect(answered.status).toBe(200);
    expect(JSON.parse(answered.body)).toMatchObject({ trigger: 'stale_interaction', code: 'interaction_stale', requestId: 'req-ui-2' });
    const [row] = await f.obs.store.list();
    expect(await f.obs.store.read(row!.id)).toMatchObject({ interaction, session: { pendingInteractionIds: ['approval-1'], claimedInteractionIds: ['approval-1'] } });
    expect((await report({ requestId: 'req-ui-3', interaction: { ...interaction, interactionId: '' } })).status).toBe(400);
  });
  it('records a slow "Syncing…" a page reports with its duration and the stage it waited on, and nothing else', async () => {
    const f = await fixture();
    const report = (body: unknown) => f.obs.control({ method: 'POST', path: '/remote/incidents', body: JSON.stringify(body) })!;
    const answered = await report({ requestId: 'req-ui-9', sessionRef: 'cc33', agentId: 'agent-1', syncSlow: { ms: 7400, stage: 'attach' } });
    expect(answered.status).toBe(200);
    expect(JSON.parse(answered.body)).toMatchObject({ trigger: 'sync_slow', code: 'sync_slow', requestId: 'req-ui-9', sessionRef: 'cc33' });
    const [row] = await f.obs.store.list();
    const record = await f.obs.store.read(row!.id);
    expect(record).toMatchObject({ syncSlow: { ms: 7400, stage: 'attach' } });
    expect(JSON.stringify(record)).not.toMatch(/prompt|title|text/);
    expect((await report({ requestId: 'req-ui-10', syncSlow: { ms: 7400, stage: 'attach', text: 'hello' } })).status).toBe(400);
    // The time in each stage, and a sync still going, are kept as the page sent them.
    const timed = { ms: 16000, stage: 'host', spent: { connection: 1000, host: 15000 }, open: true };
    expect((await report({ requestId: 'req-ui-11', syncSlow: timed })).status).toBe(200);
    const rows = await f.obs.store.list();
    const kept = await Promise.all(rows.map(each => f.obs.store.read(each.id)));
    expect(kept.map(each => (each as { syncSlow?: unknown }).syncSlow)).toContainEqual(timed);
  });
  it('records a bot whose presence the Relay found abnormal with its cause and codes, and nothing else', async () => {
    const f = await fixture();
    const report = (body: unknown) => f.obs.control({ method: 'POST', path: '/remote/incidents', body: JSON.stringify(body) })!;
    const answered = await report({ requestId: 'presence-abc123', sessionRef: 'cc33', presence: { cause: 'offline', reason: 'open_failed', failure: 'native_unresponsive', providerId: 'claude', durationMs: 90_000 } });
    expect(answered.status).toBe(200);
    expect(JSON.parse(answered.body)).toMatchObject({ trigger: 'presence_abnormal', code: 'bot_presence_abnormal', requestId: 'presence-abc123' });
    const [row] = await f.obs.store.list();
    expect(await f.obs.store.read(row!.id)).toMatchObject({ presence: { cause: 'offline', reason: 'open_failed', failure: 'native_unresponsive', durationMs: 90_000 } });
    expect((await report({ requestId: 'presence-abc124', presence: { cause: 'offline', text: 'hello' } })).status).toBe(400);
    expect((await report({ requestId: 'presence-abc125', presence: { cause: 'sleepy' } })).status).toBe(400);
  });
  it('answers the owner reads of the host routes (B6)', async () => {
    const f = await fixture();
    expect(f.obs.control({ method: 'GET', path: '/remote/catalog' })).toBeUndefined();
    const list = await f.obs.control({ method: 'GET', path: '/remote/incidents' })!;
    expect(JSON.parse(list.body)).toEqual({ incidents: [] });
    expect((await f.obs.control({ method: 'GET', path: '/remote/incidents/stats' })!).status).toBe(200);
    expect((await f.obs.control({ method: 'GET', path: '/remote/incidents/inc-00000000-0000' })!).status).toBe(404);
  });
});
