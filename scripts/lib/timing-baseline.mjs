// The timings of the last release, wherever a gate runs. A release uploads `timing-baseline.json` beside its other assets: the
// timing budgets its gate receipts kept, per machine platform (the Mac and Linux measure the same page differently). A gate in a
// fresh worktree downloads it from the public release; the receipts kept on this machine are the fallback.
import { compareBudgets } from './release-gate.mjs';

export const TIMING_BASELINE_ASSET = 'timing-baseline.json';

/**
 * The baseline of a release from its gate receipts: `{ version: 1, release, commit, platforms: { <platform>: { budgets, finishedAt } } }`,
 * the newest receipt with budgets per platform; null when no receipt kept any.
 */
export function timingBaseline(receipts, { release, commit }) {
  const platforms = {};
  for (const receipt of receipts) {
    const platform = receipt.machine?.platform;
    if (!platform || !receipt.budgets?.length) continue;
    const kept = platforms[platform];
    if (!kept || String(receipt.finishedAt ?? '') > String(kept.finishedAt ?? '')) platforms[platform] = { budgets: receipt.budgets, finishedAt: receipt.finishedAt ?? null };
  }
  return Object.keys(platforms).length ? { version: 1, release, commit, platforms } : null;
}

/** The newest controller-v* tag whose commit is not HEAD: the release a gate compares with. */
export function lastRelease({ tags, tagCommit, head }) {
  for (const tag of tags) {
    const commit = tagCommit(tag);
    if (commit && commit !== head) return { release: tag, commit };
  }
  return undefined;
}

/** The download URL of a release asset, from the origin remote of a GitHub repository; undefined for another host. */
export function releaseAssetUrl(remote, tag, asset = TIMING_BASELINE_ASSET) {
  const match = /github\.com[:/]([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(remote ?? '');
  return match ? `https://github.com/${match[1]}/${match[2]}/releases/download/${tag}/${asset}` : undefined;
}

/**
 * The budgets to compare with and where they came from: the release's asset for this platform first, then the newest receipt on this
 * machine for the release's commit. `download(url)` resolves to the parsed asset or undefined.
 */
export async function baselineBudgets({ release, commit, platform, assetUrl, download, localReceipts }) {
  let reason;
  if (assetUrl) {
    try {
      const baseline = await download(assetUrl);
      const budgets = baseline?.release === release ? baseline.platforms?.[platform]?.budgets : undefined;
      if (budgets?.length) return { budgets, source: `${release}'s ${TIMING_BASELINE_ASSET} (${platform})` };
      reason = baseline ? `${release}'s ${TIMING_BASELINE_ASSET} has no ${platform} timings` : `${release} has no ${TIMING_BASELINE_ASSET}`;
    } catch (error) { reason = `${TIMING_BASELINE_ASSET} of ${release} could not be read (${error.message})`; }
  } else reason = 'the origin remote is not a GitHub repository';
  const local = localReceipts.filter(receipt => receipt.commit === commit && receipt.budgets?.length)
    .sort((a, b) => String(b.finishedAt ?? '').localeCompare(String(a.finishedAt ?? '')))[0];
  if (local) return { budgets: local.budgets, source: `${release}'s receipt on this machine (${local.finishedAt ?? 'undated'})` };
  return { reason: `${reason}, and this machine keeps no receipt of it with timings` };
}

/** The comparison a gate prints and keeps: its lines and warnings, and the record for the receipt; `missing` when there is no baseline. */
export async function compareWithLastRelease(budgets, { tags, tagCommit, head, platform, remote, download, localReceipts }) {
  const last = lastRelease({ tags, tagCommit, head });
  if (!last) return { missing: 'no earlier controller-v* release to compare with' };
  const found = await baselineBudgets({ ...last, platform, assetUrl: releaseAssetUrl(remote, last.release), download, localReceipts });
  if (!found.budgets) return { missing: `no timings of ${last.release} to compare with: ${found.reason}` };
  const comparison = compareBudgets(budgets, found.budgets, { release: last.release });
  return { ...comparison, source: found.source, record: { release: last.release, commit: last.commit, source: found.source,
    rises: comparison.compared.map(({ scenario, check, label, previousMs, valueMs, riseMs }) => ({ scenario, check, label, previousMs, valueMs, riseMs })) } };
}

/** Downloads a JSON asset; undefined when the release has no such asset (404). */
export async function downloadJson(url, { timeoutMs = 20_000, fetchImpl = fetch } = {}) {
  const response = await fetchImpl(url, { redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) });
  if (response.status === 404) return undefined;
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}
