import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { SessionIncident } from '@orchardworks/agent-remote-protocol';
import { buildIncident } from './incident-record.js';
import { createIncidentStore, INCIDENT_DEDUP_MS, INCIDENT_MAX_AGE_MS, MAX_INCIDENTS } from './incident-store.js';

const dirs: string[] = [];
afterEach(async () => { await new Promise(resolve => setTimeout(resolve, 10));
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true, maxRetries: 5 }))); });
async function fixture(start = 1_796_300_000_000) {
  const dir = await mkdtemp(join(tmpdir(), 'incidents-')); dirs.push(dir);
  let t = start; const store = createIncidentStore({ dir, now: () => t });
  const incident = (extra: Partial<SessionIncident> = {}): SessionIncident => buildIncident({ id: store.newId(), trigger: 'open_failed', capturedAt: t, code: 'resume_rejected', sessionRef: 'aa11',
    controller: { version: '0.3.26' }, machine: { loadAverage: [1, 1, 1], freeMemoryRatio: 0.2, controllerRssBytes: 1 }, ...extra });
  return { dir, store, incident, advance: (ms: number) => { t += ms; } };
}

describe('incident store', () => {
  it('writes a record whole and reads it back, newest first in the list (T1, T4)', async () => {
    const f = await fixture();
    const a = f.incident({ sessionRef: 'a1' }); await f.store.write(a); f.advance(1000);
    const b = f.incident({ sessionRef: 'b1' }); await f.store.write(b);
    expect(await f.store.read(a.id)).toEqual(a);
    expect((await f.store.list()).map(row => row.id)).toEqual([b.id, a.id]);
    expect((await readdir(f.dir)).filter(name => name.endsWith('.tmp'))).toEqual([]);
    await writeFile(join(f.dir, 'inc-bad00000-0000.json'), '{"nope":1}');
    expect(await f.store.list()).toHaveLength(2);
    expect(await f.store.read('../etc/passwd')).toBeUndefined();
  });
  it('counts the same session and code inside 10 minutes as a repeat of the first record (T3)', async () => {
    const f = await fixture();
    const first = f.incident(); await f.store.write(first);
    f.advance(INCIDENT_DEDUP_MS - 1);
    expect(await f.store.write(f.incident())).toEqual({ id: first.id, repeated: true });
    expect(await f.store.write(f.incident())).toEqual({ id: first.id, repeated: true });
    expect(await f.store.read(first.id)).toMatchObject({ repeats: 2, lastRepeatAt: first.capturedAt + INCIDENT_DEDUP_MS - 1 });
    f.advance(1);
    expect((await f.store.write(f.incident())).repeated).toBe(false);
    expect(await f.store.list()).toHaveLength(2);
  });
  it('does not deduplicate another code, another session, a manual report or a record with no session (T3)', async () => {
    const f = await fixture();
    await f.store.write(f.incident());
    expect((await f.store.write(f.incident({ code: 'release_timeout' }))).repeated).toBe(false);
    expect((await f.store.write(f.incident({ sessionRef: 'bb22' }))).repeated).toBe(false);
    expect((await f.store.write(f.incident({ trigger: 'manual' }), { manual: true })).repeated).toBe(false);
    expect((await f.store.write(f.incident({ sessionRef: undefined }))).repeated).toBe(false);
    expect((await f.store.write(f.incident({ sessionRef: undefined }))).repeated).toBe(false);
  });
  it('keeps at most 50 records and none older than 7 days (T2)', async () => {
    const f = await fixture();
    for (let index = 0; index < MAX_INCIDENTS + 5; index++) { await f.store.write(f.incident({ sessionRef: `a${index.toString(16)}` })); f.advance(1000); }
    expect(await f.store.list()).toHaveLength(MAX_INCIDENTS);
    f.advance(INCIDENT_MAX_AGE_MS);
    await f.store.write(f.incident({ sessionRef: 'fee1' }));
    expect((await f.store.list()).map(row => row.sessionRef)).toEqual(['fee1']);
  });
  it('computes stats from recorded opens only: rate, p95 of the successful, hangs, top codes (T5, T6)', async () => {
    const f = await fixture();
    expect(await f.store.stats()).toEqual({ windowMs: 86_400_000, opens: 0, succeeded: 0, hangs: 0, topCodes: [] });
    for (let index = 1; index <= 19; index++) await f.store.recordOpen({ t: 'done', id: `ok${index}`, op: 'session_attach', ok: true, ms: index * 100, at: 1_796_300_000_000 });
    await f.store.recordOpen({ t: 'done', id: 'bad1', op: 'session_attach', ok: false, ms: 15_000, at: 1_796_300_000_000, code: 'native_unresponsive' });
    await f.store.recordOpen({ t: 'done', id: 'send1', op: 'send', ok: false, ms: 1, at: 1_796_300_000_000, code: 'x' });
    await f.store.recordOpen({ t: 'hang', id: 'never', op: 'session_attach', at: 1_796_300_000_000 });
    await f.store.recordOpen({ t: 'hang', id: 'ok3', op: 'session_attach', at: 1_796_300_000_000 });
    const stats = await f.store.stats();
    expect(stats).toMatchObject({ opens: 21, succeeded: 19, hangs: 2, p95Ms: 1900 });
    expect(stats.successRate).toBeCloseTo(0.905, 3);
    expect(stats.topCodes).toEqual([{ code: 'hang', count: 1 }, { code: 'native_unresponsive', count: 1 }]);
    f.advance(86_400_001);
    expect((await f.store.stats()).opens).toBe(0);
  });
  it('counts the opens that found the runtime already resident as warm hits and gives the share of all opens', async () => {
    const f = await fixture();
    expect(await f.store.stats()).not.toHaveProperty('warmHitRate');
    for (let index = 1; index <= 3; index++) await f.store.recordOpen({ t: 'done', id: `warm${index}`, op: 'session_attach', ok: true, ms: 5, at: 1_796_300_000_000, warm: true });
    await f.store.recordOpen({ t: 'done', id: 'cold1', op: 'session_attach', ok: true, ms: 2800, at: 1_796_300_000_000 });
    await f.store.recordOpen({ t: 'done', id: 'bad1', op: 'session_attach', ok: false, ms: 9000, at: 1_796_300_000_000, code: 'resume_rejected' });
    expect(await f.store.stats()).toMatchObject({ opens: 5, warmHits: 3, warmHitRate: 0.6 });
  });
});
