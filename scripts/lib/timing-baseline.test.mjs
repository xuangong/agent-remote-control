import assert from 'node:assert/strict';
import test from 'node:test';
import { baselineBudgets, compareWithLastRelease, downloadJson, lastRelease, releaseAssetUrl, timingBaseline } from './timing-baseline.mjs';

const budget = (valueMs, label = 'claude 300 ms 2% loss') => ({ scenario: 'M1', check: 'first-paint-from-device-store', label, valueMs, budgetMs: 300 });
const commits = { 'controller-v0.3.52': 'c52', 'controller-v0.3.51': 'c51' };
const tagCommit = tag => commits[tag];
const tags = Object.keys(commits);
const asset = { version: 1, release: 'controller-v0.3.52', commit: 'c52', platforms: { linux: { budgets: [budget(276)] }, darwin: { budgets: [budget(128)] } } };

test('a baseline keeps the newest receipt with timings per platform, and none when no receipt kept any', () => {
  const receipts = [
    { machine: { platform: 'linux' }, finishedAt: '2026-12-12T01:00:00Z', budgets: [budget(280)] },
    { machine: { platform: 'linux' }, finishedAt: '2026-12-12T02:00:00Z', budgets: [budget(276)] },
    { machine: { platform: 'darwin' }, finishedAt: '2026-12-12T03:00:00Z', budgets: [] }];
  assert.deepEqual(timingBaseline(receipts, { release: 'controller-v0.3.52', commit: 'c52' }),
    { version: 1, release: 'controller-v0.3.52', commit: 'c52', platforms: { linux: { budgets: [budget(276)], finishedAt: '2026-12-12T02:00:00Z' } } });
  assert.equal(timingBaseline([receipts[2]], { release: 'controller-v0.3.52', commit: 'c52' }), null);
});

test("the release compared with is the newest tag other than HEAD's, and its asset URL comes from a GitHub origin", () => {
  assert.deepEqual(lastRelease({ tags, tagCommit, head: 'c52' }), { release: 'controller-v0.3.51', commit: 'c51' });
  assert.deepEqual(lastRelease({ tags, tagCommit, head: 'c53' }), { release: 'controller-v0.3.52', commit: 'c52' });
  assert.equal(lastRelease({ tags: [], tagCommit, head: 'c53' }), undefined);
  const url = 'https://github.com/owner/repo/releases/download/controller-v0.3.52/timing-baseline.json';
  for (const remote of ['https://github.com/owner/repo.git', 'git@github.com:owner/repo.git', 'https://github.com/owner/repo']) assert.equal(releaseAssetUrl(remote, 'controller-v0.3.52'), url);
  assert.equal(releaseAssetUrl('https://gitlab.com/owner/repo.git', 'controller-v0.3.52'), undefined);
});

test("the release's asset for this platform comes first, then this machine's receipt, and a missing baseline says why", async () => {
  const local = [{ commit: 'c52', finishedAt: '2026-12-12T00:00:00Z', budgets: [budget(300)] }];
  const at = { release: 'controller-v0.3.52', commit: 'c52', assetUrl: 'url' };
  assert.deepEqual(await baselineBudgets({ ...at, platform: 'linux', download: async () => asset, localReceipts: local }),
    { budgets: [budget(276)], source: "controller-v0.3.52's timing-baseline.json (linux)" });
  assert.deepEqual(await baselineBudgets({ ...at, platform: 'linux', download: async () => undefined, localReceipts: local }),
    { budgets: [budget(300)], source: "controller-v0.3.52's receipt on this machine (2026-12-12T00:00:00Z)" });
  assert.deepEqual(await baselineBudgets({ ...at, platform: 'win32', download: async () => asset, localReceipts: [] }),
    { reason: "controller-v0.3.52's timing-baseline.json has no win32 timings, and this machine keeps no receipt of it with timings" });
  assert.deepEqual(await baselineBudgets({ ...at, platform: 'linux', download: async () => { throw new Error('offline'); }, localReceipts: [] }),
    { reason: 'timing-baseline.json of controller-v0.3.52 could not be read (offline), and this machine keeps no receipt of it with timings' });
  // An asset of another release (a re-tag) is not this release's timings.
  assert.equal((await baselineBudgets({ ...at, platform: 'linux', download: async () => ({ ...asset, release: 'controller-v0.3.50' }), localReceipts: [] })).budgets, undefined);
});

test('a gate with no local receipts compares with the downloaded baseline and warns on a rise over 20 ms', async () => {
  const urls = [];
  const result = await compareWithLastRelease([budget(300)], { tags, tagCommit, head: 'c53', platform: 'linux', remote: 'git@github.com:owner/repo.git',
    download: async url => { urls.push(url); return asset; }, localReceipts: [] });
  assert.deepEqual(urls, ['https://github.com/owner/repo/releases/download/controller-v0.3.52/timing-baseline.json']);
  assert.deepEqual(result.warnings, ['WARNING: M1 first-paint-from-device-store (claude 300 ms 2% loss) rose 24 ms over controller-v0.3.52 (276 -> 300 ms), more than 20 ms']);
  assert.deepEqual(result.record, { release: 'controller-v0.3.52', commit: 'c52', source: "controller-v0.3.52's timing-baseline.json (linux)",
    rises: [{ scenario: 'M1', check: 'first-paint-from-device-store', label: 'claude 300 ms 2% loss', previousMs: 276, valueMs: 300, riseMs: 24 }] });
  assert.deepEqual(await compareWithLastRelease([budget(300)], { tags: [], tagCommit, head: 'c53', platform: 'linux', remote: '', download: async () => asset, localReceipts: [] }),
    { missing: 'no earlier controller-v* release to compare with' });
});

test('downloads a JSON asset, undefined for a release without it, and fails on another status', async () => {
  const respond = (status, body) => async () => ({ status, ok: status < 300, json: async () => body });
  assert.deepEqual(await downloadJson('u', { fetchImpl: respond(200, asset) }), asset);
  assert.equal(await downloadJson('u', { fetchImpl: respond(404) }), undefined);
  await assert.rejects(downloadJson('u', { fetchImpl: respond(500) }), /HTTP 500/);
});
