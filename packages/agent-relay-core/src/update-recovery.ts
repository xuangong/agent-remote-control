import { compareControllerVersions, controllerUpdateTarget, isControllerRelease, type ControllerRelease } from '@orchardworks/agent-remote-protocol';
import type { BrokerState } from './broker-state.js';
import { BrokerError, type Host, type RpcResponse } from './broker-types.js';
import { validTeamHolds, type TeamHold } from './team-maintenance.js';
import { selected } from './team-update.js';

const conflict = () => new BrokerError(409, 'maintenance_conflict', 'Verify the isolated installation and fresh recovery approval.');
const binding = (row: Required<NonNullable<TeamHold['approval']>>) =>
  [row.installation, row.version, row.revision, row.operation.id, row.operation.requestedAt];

async function verified(key: string, signature: unknown, payload: unknown) {
  if (!/^[A-Za-z0-9+/]{59}=$/.test(key) || typeof signature !== 'string' || !/^[A-Za-z0-9+/]{86}==$/.test(signature)) return false;
  const bytes = (base64: string) => Uint8Array.from(atob(base64), c => c.charCodeAt(0));
  try {
    const publicKey = await crypto.subtle.importKey('spki', bytes(key), 'Ed25519', false, ['verify']);
    return await crypto.subtle.verify('Ed25519', publicKey, bytes(signature), new TextEncoder().encode(JSON.stringify(payload)));
  } catch { return false; }
}

// A lost POST is read back through maintenance inventory. No retry can enqueue a second RPC.
export async function recoverUpdate(state: BrokerState, host: Host, key: string, input: Record<string, unknown>,
  latest: () => Promise<ControllerRelease | null | undefined>, status: () => Promise<RpcResponse>,
  send: (body: string) => Promise<RpcResponse>, checkOwner: () => void, now: () => number) {
  const hold = state.teamHolds.find(row => row.hostId === host.id);
  const original = hold?.pendingUpdate, source = hold?.completedUpdate;
  const { operationId, evidence, at, signature } = input;
  const controller = host.controller, connection = host.connectionId, generation = host.generation;
  if (!hold || !source || !original || hold.phase !== 'open' || hold.isolatedUpdate || hold.refusedUpdate
    || !connection || original.version !== '0.3.67' || !controller?.remoteUpdate || controller.version !== '0.3.66'
    || source.version !== controller.version || source.revision !== controller.revision || hold.revision !== source.revision
    || source.installation !== original.installation || source.operation.id === original.operation.id
    || typeof operationId !== 'string' || !/^[A-Za-z0-9_-]{8,128}$/.test(operationId)
    || [source.operation.id, original.operation.id].includes(operationId)
    || typeof evidence !== 'string' || !/^[a-f0-9]{64}$/.test(evidence)
    || typeof at !== 'number' || !Number.isSafeInteger(at) || at <= original.operation.requestedAt) throw conflict();
  const check = (current: TeamHold) => {
    checkOwner();
    const time = now();
    if (time < at || time - at >= 120000 || !state.teamHolds.includes(current)
      || !host.ready || host.generation !== generation || host.controller !== controller || host.connectionId !== connection || !selected(state, host, original)) throw conflict();
  };
  check(hold);
  const release = await latest();
  if (!isControllerRelease(release) || controllerUpdateTarget(release, controller) !== release
    || compareControllerVersions(release.version, '0.3.69') < 0 || [source.revision, original.revision].includes(release.revision)) throw conflict();
  const { version, revision, sha256 } = release;
  const payload = ['arc-isolated-update-v1', host.id, hold.generation, binding(source), binding(original),
    operationId, version, revision, sha256, connection, evidence, at];
  if (!await verified(key, signature, payload)) throw conflict();
  check(hold);
  const result = await status();
  let prior;
  try { prior = result.status === 200 && JSON.parse(result.body); } catch { throw conflict(); }
  if (!Number.isSafeInteger(prior?.updatedAt) || !(prior?.phase === 'idle' && prior.operationId === undefined && prior.version === undefined)
    && !(prior?.phase === 'succeeded' && prior.version === source.version && prior.operationId === source.operation.id
      && prior.updatedAt > source.operation.requestedAt && prior.updatedAt < original.operation.requestedAt)) throw conflict();
  const next = await state.commit<TeamHold>(draft => {
    check(hold);
    const replacement = { installation: source.installation, version, revision, operation: { id: operationId, requestedAt: now() } };
    const updated: TeamHold = { ...hold, generation: hold.generation + 1, pendingUpdate: replacement,
      isolatedUpdate: { outcome: 'unknown', generation: hold.generation, source, original, replacement, sha256, evidence } };
    const holds = state.teamHolds.map(item => item === hold ? updated : item);
    if (!validTeamHolds(holds)) throw conflict();
    draft.teamHolds = holds;
    return { value: updated, publish() { state.teamHolds = holds; } };
  });
  check(next);
  return send(JSON.stringify({ version, operationId }));
}
