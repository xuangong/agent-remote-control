// Owner-driver adapter for an already protected Relay. Keep this tooling separate from the target checkout.
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { checkedDrain, lastWorkerVersion, Refusal, runRelayDeploy } from './release-controller.mjs';
import { binding } from './team-drain-preflight.mjs';

const sha256 = text => createHash('sha256').update(text).digest('hex');
const commit = value => typeof value === 'string' && /^[0-9a-f]{40}$/.test(value);
const requireMatch = ok => {
  if (!ok) throw new Refusal('Reviewed Relay deployment mismatch. Stop and reconcile with the independent owner.');
};

function verifyTree(ctx, expected, remote = false) {
  const git = (...args) => {
    const result = ctx.read(['git', ...args]);
    requireMatch(result.status === 0);
    return result.stdout.trim();
  };
  requireMatch(git('rev-parse', 'HEAD') === expected && git('status', '--porcelain') === '');
  if (remote) requireMatch(git('rev-parse', '--abbrev-ref', 'HEAD') === 'main' &&
    git('ls-remote', '--exit-code', 'origin', 'refs/heads/main') === expected + '\trefs/heads/main');
}

function verifiedInputs(ctx, recovery, review, remote) {
  const { targetCommit, recoveryCommit, workerVersion, planSHA256, bindingSHA256 } = review;
  requireMatch(commit(targetCommit) && commit(recoveryCommit) && targetCommit !== recoveryCommit);
  requireMatch(typeof workerVersion === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(workerVersion));
  verifyTree(ctx, targetCommit, remote);
  verifyTree(recovery, recoveryCommit);
  requireMatch(!!ctx.teamDrainPlan && !ctx.directTeamDrain);
  const plan = ctx.readText(ctx.teamDrainPlan);
  requireMatch(sha256(plan) === planSHA256);
  const check = tree => checkedDrain({
    teamDrainPlan: ctx.teamDrainPlan,
    readText: path => path === ctx.teamDrainPlan ? plan : tree.readText(path),
  });
  const drain = check(ctx);
  requireMatch(drain.value.startsWith('v2:') && sha256(drain.value) === bindingSHA256 &&
    isDeepStrictEqual(check(recovery), drain));
  return { drain, plan };
}

/** Offline checks against two separate trusted checkouts. Return only non-sensitive evidence. */
export function checkRelayReview(ctx, recovery, review) {
  const { drain } = verifiedInputs(ctx, recovery, review, false);
  return { count: drain.count, config: drain.config };
}

/** Only a trusted independent driver may implement reserve. It must retain exclusion through acceptance. */
export async function runReviewedRelayDeploy(ctx, recovery, approval, reserve) {
  const review = structuredClone(approval);
  requireMatch(!ctx.dry && typeof reserve === 'function');
  const { drain, plan: pinnedPlan } = verifiedInputs(ctx, recovery, review, false);
  const readText = path => path === ctx.teamDrainPlan ? pinnedPlan : ctx.readText(path);
  const worker = ['pnpm', '--filter', '@orchardworks/agent-relay-cloudflare', 'exec', 'wrangler'];
  const config = ['--config', drain.config];
  const list = [...worker, 'deployments', 'list', ...config];
  const deploy = [...worker, 'deploy', ...config, '--var', binding + ':' + drain.value];
  let listed = false;
  let reserved = false;
  await runRelayDeploy({
    ...ctx,
    readText,
    capture(argv) {
      if (isDeepStrictEqual(argv, list)) {
        requireMatch(!listed);
        const listing = ctx.capture(argv);
        requireMatch(lastWorkerVersion(listing) === review.workerVersion);
        listed = true;
        return listing;
      }
      requireMatch(listed && !reserved && isDeepStrictEqual(argv, deploy));
      verifiedInputs(ctx, recovery, review, true);
      const attemptId = randomUUID();
      const receipt = reserve({ review: structuredClone(review), attemptId });
      requireMatch(isDeepStrictEqual(receipt, { attemptId, targetCommit: review.targetCommit,
        recoveryCommit: review.recoveryCommit, planSHA256: review.planSHA256,
        active: [{ version: review.workerVersion, percentage: 100, bindingSHA256: review.bindingSHA256 }],
        exclusive: true, inventoryVerified: true, recoveryVerified: true, reserved: true }));
      reserved = true;
      return ctx.capture(argv);
    },
    exec(argv, ...args) {
      if (argv[0] === 'git') {
        requireMatch(reserved);
        verifyTree(ctx, review.targetCommit);
        if (argv[1] === 'tag') requireMatch(argv.at(-1) === review.targetCommit);
      }
      return ctx.exec(argv, ...args);
    },
  });
  requireMatch(reserved);
}
