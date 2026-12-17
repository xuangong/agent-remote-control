import { initialDrainBinding } from '../../packages/agent-relay-cloudflare/scripts/initial-team-drain.mjs';

export const binding = 'AGENT_REMOTE_INITIAL_TEAM_DRAIN';
const valid = condition => { if (!condition) throw Error('Invalid Team drain plan'); };
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

/** Check independent registration evidence and both proposed bindings against the exact local Wrangler target. */
export function preflightTeamDrain(plan, readText) {
  const { target, snapshot, scope, forward, recovery } = plan;
  valid(['wrangler.jsonc', 'wrangler.journals-enabled.jsonc'].includes(target.config));
  const config = JSON.parse(readText('packages/agent-relay-cloudflare/' + target.config)
    .split('\n').filter(line => !line.trim().startsWith('//')).join('\n').replace(/,(\s*[}\]])/g, '$1'));
  valid(target.worker === config.name && target.origin === config.vars.AGENT_REMOTE_RELAY_URL &&
    config.vars[binding] === undefined && config.main === '../../dist/cloudflare/worker.js' &&
    config.durable_objects.bindings.some(item => item.name === 'RELAY' && item.class_name === 'RelayObject'));
  for (const record of [snapshot, forward, recovery]) {
    valid(record.worker === target.worker && record.origin === target.origin && record.config === target.config);
  }
  valid(snapshot.complete === true && Array.isArray(snapshot.hosts) && snapshot.count === snapshot.hosts.length);
  valid(snapshot.hosts.every(row => digest(row.host) && digest(row.installation) && typeof row.affected === 'boolean'));
  valid(snapshot.hosts.filter(row => row.affected).length === scope.count);
  const expected = initialDrainBinding(scope);
  valid(forward.binding === expected && recovery.binding === expected);
  for (const { host, installation } of scope.writers) {
    const candidates = snapshot.hosts.filter(row => row.host === host || row.installation === installation);
    valid(candidates.length === 1 && candidates[0].affected && candidates[0].host === host && candidates[0].installation === installation &&
      digest(candidates[0].build) && ['online', 'offline'].includes(candidates[0].state));
  }
  return { config: target.config, value: expected, count: scope.count };
}
