// Version 2 grants bind the browser and account across logins. Challenges and redemption tickets die with the connection.
import { randomUUID } from 'node:crypto';
import { deviceMessage, isDeviceOperation, isDeviceUpdate, isHostProviderExecutableChange, type DeviceOperation } from '@orchardworks/agent-remote-protocol';
import type { createHostBroker } from './broker.js';
import type { HostedAuthenticationProvider } from './auth-provider.js';
import type { RelayState, SavedGatewaySession } from './state.js';
import type { createSecurityPolicy } from './security.js';
import { readJson } from './request.js';

type Broker = Pick<ReturnType<typeof createHostBroker>, 'deviceTargets' | 'deviceOperation' | 'authenticateDevice'>;
type Pending = { operation: DeviceOperation; activationDeadline?: number; sessionHash: string; broker: Broker };
type Redemption = Pending & { signature: string; redeemed: boolean };
const reply = (status: number, body: unknown = { error: 'Device trust is unavailable. Refresh Security settings.' }) =>
  Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
const denied = () => reply(403);
const live = (record: SavedGatewaySession) => !record.trustDisabled && !record.commandLine && !!record.browserId && record.sessionExpiresAt > Date.now() && record.grant.expiresAt > Date.now();

export function createDeviceTrust(ports: {
  origin: string; state: RelayState; security: ReturnType<typeof createSecurityPolicy>; authentication: HostedAuthenticationProvider;
  browser(request: Request): SavedGatewaySession | undefined;
  broker(namespace: string): Broker | undefined;
  available(): boolean;
}) {
  const challenges = new Map<string, Pending>();
  const tickets = new Map<string, Redemption>();
  const approved = new Map<string, Pending>();
  const activations = new Map<string, Pending>();
  function persistent(session: SavedGatewaySession) {
    return ports.state.read().tenants.find(item => item.namespace === session.grant.namespace && item.subject === session.grant.subject)
      ?.deviceGrants?.filter(entry => entry.browserId === session.browserId).map(entry => entry.grant) ?? [];
  }
  const prompting = new Set<string>();
  function current(pending: Pending) {
    const { operation: op, sessionHash, broker } = pending;
    const record = ports.state.read().sessions.find(item => item.hash === sessionHash);
    const target = broker.deviceTargets(op.subject).find(item => item.hostId === op.grant.hostId);
    if (!ports.available() || ports.broker(op.namespace) !== broker || !record || !live(record) ||
      record.grant.subject !== op.subject || record.grant.namespace !== op.namespace || (pending.activationDeadline ?? op.expiresAt) <= Date.now() ||
      !target || target.connectionId !== op.connectionId || target.installationId !== op.grant.installationId) return false;
    if ((op.version === 'arc-device-v2' && !target.persistent) || (op.grant.scope === 'controller-update' && !target.updates)) return false;
    const grants = op.version === 'arc-device-v2' ? persistent(record) : record.trustedDevices;
    const existing = grants?.find(item => item.hostId === target.hostId && item.scope === op.grant.scope);
    return op.action === 'enroll' ? !existing && ports.security.recent(record.grant.authenticatedAt)
      : existing?.id === op.grant.id && existing.publicKey === op.grant.publicKey && existing.installationId === target.installationId;
  }
  async function authorized(pending: Pending) {
    if (!current(pending)) return false;
    const session = ports.state.read().sessions.find(item => item.hash === pending.sessionHash)!;
    // Do not accept outage grace as positive device authority.
    const result = await ports.authentication.renew(session.grant);
    return result.status === 'active' && result.subject === pending.operation.subject && result.validUntil > Date.now()
      && (result.expiresAt ?? 0) > Date.now() && (pending.operation.action !== 'enroll' || ports.security.recent(result.authenticatedAt))
      && current(pending);
  }
  async function redeem(request: Request, body: Record<string, unknown>) {
    if (request.headers.has('origin') || request.headers.has('cookie') || typeof body.ticket !== 'string') return denied();
    const token = /^Bearer ([^\s]{1,256})$/i.exec(request.headers.get('authorization') ?? '')?.[1];
    const activation = body.activation === true;
    const proof = activation ? undefined : tickets.get(body.ticket);
    const pending = activation ? activations.get(body.ticket) : proof;
    if (!pending || !token) return denied();
    const device = pending.broker.authenticateDevice(token);
    if (!device || device.hostId !== pending.operation.grant.hostId) return denied();
    if (activation) activations.delete(body.ticket);
    else tickets.delete(body.ticket);
    if (!await authorized(pending) || !device.current() || request.signal.aborted) return denied();
    if (!proof) return reply(200, { approved: true });
    let continuation: string | undefined;
    if (isDeviceUpdate(pending.operation.action)) {
      for (const [key, item] of activations) if ((item.activationDeadline ?? 0) <= Date.now()) activations.delete(key);
      if (activations.size >= 512) return denied();
      continuation = randomUUID();
      activations.set(continuation, { operation: pending.operation, broker: pending.broker,
        sessionHash: pending.sessionHash, activationDeadline: Date.now() + 600_000 });
    }
    proof.redeemed = true;
    return reply(200, { operation: pending.operation, signature: proof.signature, continuation });
  }
  async function finish(session: SavedGatewaySession, body: Record<string, unknown>, request: Request) {
    if (typeof body.nonce !== 'string' || typeof body.signature !== 'string' || !/^[A-Za-z0-9+/]{86}==$/.test(body.signature)) return denied();
    const pending = challenges.get(body.nonce);
    if (!pending || pending.sessionHash !== session.hash) return denied();
    challenges.delete(body.nonce);
    const { operation, broker } = pending;
    const { hostId, publicKey } = operation.grant;
    try {
      const key = await crypto.subtle.importKey('raw', Buffer.from(publicKey, 'base64'), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
      if (!await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key,
        Buffer.from(body.signature, 'base64'), new TextEncoder().encode(deviceMessage(operation)))) return denied();
    } catch { return denied(); }
    if (!current(pending) || tickets.size >= 512 || request.signal.aborted) return denied();
    const enroll = operation.action === 'enroll';
    if (isDeviceUpdate(operation.action) && !await authorized(pending)) return denied();
    const target = JSON.stringify([operation.namespace, hostId]);
    if (enroll) {
      if (prompting.has(target) || !ports.security.allow('enrollment:' + target, 3, 60_000)) return denied();
      prompting.add(target);
    }
    const ticket = randomUUID();
    const proof: Redemption = { ...pending, signature: body.signature, redeemed: false };
    tickets.set(ticket, proof);
    try {
      const result = await broker.deviceOperation(operation, ticket);
      if (!proof.redeemed || !current(pending) || request.signal.aborted) return denied();
      if (enroll) {
        if (result.status !== 200 || result.body !== '{"approved":true}') {
          await ports.security.record(operation.subject, 'browser_trusted', 'denied', hostId);
          return denied();
        }
        // Only the browser still waiting for this approval can commit it. Closing Settings abandons it.
        const confirmation = randomUUID();
        for (const [key, item] of approved) if (item.operation.expiresAt <= Date.now()) approved.delete(key);
        if (approved.size >= 512) return denied();
        approved.set(confirmation, pending);
        return reply(200, { confirmation });
      }
      await ports.security.record(operation.subject, isDeviceUpdate(operation.action) ? 'trusted_controller_update' : 'trusted_provider_executable', result.status < 300 ? 'allowed' : 'denied', hostId);
      return new Response(result.body, { status: result.status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
    } catch { return reply(409); }
    finally {
      tickets.delete(ticket);
      if (enroll) prompting.delete(target);
    }
  }
  async function activate(session: SavedGatewaySession, confirmation: string, request: Request) {
    const pending = approved.get(confirmation);
    if (!pending || pending.sessionHash !== session.hash) return denied();
    approved.delete(confirmation);
    if (!await authorized(pending)) return denied();
    const { grant, subject } = pending.operation;
    const saved = await ports.state.mutate(draft => {
      const record = draft.sessions.find(item => item.hash === session.hash);
      if (!record?.browserId || !live(record) || !current(pending) || request.signal.aborted) return false;
      if (pending.operation.version === 'arc-device-v2') {
        const tenant = draft.tenants.find(item => item.namespace === record.grant.namespace && item.subject === subject);
        if (!tenant || (tenant.deviceGrants?.length ?? 0) >= 256 || tenant.deviceGrants?.some(entry =>
          entry.browserId === record.browserId && entry.grant.hostId === grant.hostId && entry.grant.scope === grant.scope)) return false;
        (tenant.deviceGrants ??= []).push({ browserId: record.browserId, label: record.label, grant });
      } else {
        if (record.trustedDevices?.some(item => item.hostId === grant.hostId) || (record.trustedDevices?.length ?? 0) >= 64) return false;
        (record.trustedDevices ??= []).push(grant);
      }
      return true;
    });
    if (!saved) return denied();
    await ports.security.record(subject, 'browser_trusted', 'allowed', grant.hostId);
    return reply(200, { approved: true });
  }
  return async function handle(request: Request) {
    if (!ports.available()) return reply(404);
    const path = new URL(request.url).pathname;
    const post = request.method === 'POST';
    if (post && request.headers.get('content-type')?.split(';')[0] !== 'application/json') return reply(415);
    const body = post ? await readJson(request) : undefined;
    if (path === '/auth/trusted-devices/redeem' && body) return redeem(request, body);
    if ((post || request.headers.has('origin')) && request.headers.get('origin') !== ports.origin) return denied();
    const session = ports.browser(request);
    if (!session || !live(session)) return denied();
    const { subject, namespace } = session.grant;
    const broker = ports.broker(namespace);
    if (!broker || !ports.security.allow('device:' + namespace, 90, 60_000)) return denied();
    const targets = broker.deviceTargets(subject);
    if (request.method === 'GET' && path === '/auth/trusted-devices') {
      const grants = ports.state.read().sessions.flatMap(record => record.grant.namespace === namespace && record.grant.subject === subject &&
        record.sessionExpiresAt > Date.now() ? (record.trustedDevices ?? []).map(grant => ({
          ...grant, current: session.hash === record.hash, label: record.label, expiresAt: record.sessionExpiresAt,
        })) : []);
      const saved = ports.state.read().tenants.find(item => item.namespace === namespace && item.subject === subject)?.deviceGrants;
      for (const entry of saved ?? []) grants.push({ ...entry.grant, label: entry.label, current: session.browserId === entry.browserId, expiresAt: 0 });
      return reply(200, { subject, namespace, label: session.grant.profile?.email ?? subject, targets, grants });
    }
    if (!body) return reply(400);
    if (path === '/auth/trusted-devices/revoke' && typeof body.id === 'string') {
      const removed = await ports.state.mutate(draft => {
        if (!draft.sessions.some(item => item.hash === session.hash && live(item))) return false;
        const tenant = draft.tenants.find(item => item.namespace === namespace && item.subject === subject);
        if (tenant?.deviceGrants?.some(entry => entry.grant.id === body.id)) {
          tenant.deviceGrants = tenant.deviceGrants.filter(entry => entry.grant.id !== body.id);
          return true;
        }
        const record = draft.sessions.find(item => item.grant.namespace === namespace && item.grant.subject === subject &&
          item.trustedDevices?.some(grant => grant.id === body.id));
        if (!record) return false;
        record.trustedDevices = record.trustedDevices!.filter(item => item.id !== body.id);
        return true;
      });
      if (removed) await ports.security.record(subject, 'browser_trust_revoked', 'allowed');
      return removed ? reply(200, { ok: true }) : denied();
    }
    if (path === '/auth/trusted-devices/activate' && typeof body.confirmation === 'string') return activate(session, body.confirmation, request);
    if (path === '/auth/trusted-devices/finish') return finish(session, body, request);
    if (path !== '/auth/trusted-devices/challenge') return reply(404);
    const target = targets.find(item => item.hostId === body.hostId);
    if (!target?.connectionId || target.installationId !== body.installationId) return denied();
    const action = body.action;
    if (action !== 'enroll' && !isHostProviderExecutableChange(action) && !isDeviceUpdate(action)) return reply(400);
    const durable = body.version === 'arc-device-v2';
    const grant = action === 'enroll' ? { id: randomUUID(), hostId: target.hostId, installationId: target.installationId,
      publicKey: body.publicKey, scope: durable ? body.scope : 'provider-executable', createdAt: Date.now() } :
      (durable ? persistent(session) : session.trustedDevices)?.find(item => item.id === body.id && item.hostId === target.hostId);
    const operation = { version: durable ? 'arc-device-v2' : 'arc-device-v1', origin: ports.origin, namespace, subject, connectionId: target.connectionId,
      grant, action, nonce: randomUUID(), expiresAt: Date.now() + 90_000 };
    if (!isDeviceOperation(operation)) return denied();
    const pending = { operation, sessionHash: session.hash, broker };
    for (const [nonce, item] of challenges) if (item.operation.expiresAt <= Date.now()) challenges.delete(nonce);
    if (challenges.size >= 1024 || !current(pending)) return denied();
    challenges.set(operation.nonce, pending);
    return reply(200, operation);
  };
}
