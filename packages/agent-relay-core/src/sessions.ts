import { browserActivity, browserGroups, browserIdentity, validBrowserId } from './browser-devices.js';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { gatewayCookieName, readGatewayCookie, type HostedGrant } from './auth.js';
import { createAuthenticationProvider, type HostedAuthenticationProvider } from './auth-provider.js';
import { authorityOutageGraceMs, resolveHostedAuth, type HostedAuthOptions } from './hosted-auth.js';
import type { RelayState, SavedGatewaySession } from './state.js';
export type { SavedGatewaySession } from './state.js';

/** Sessions whose authority is asked at the same time during the periodic renewal. */
const RENEWAL_CONCURRENCY = 4;
/** Sessions renewed by one commit; a group is short enough that the leases it renews do not lapse while it is asked. */
const RENEWAL_GROUP = 64;

export function createHostedSessions(auth: HostedAuthOptions, state: RelayState, durable: boolean, provider: HostedAuthenticationProvider = createAuthenticationProvider(resolveHostedAuth(auth), state), outageGraceMs = authorityOutageGraceMs) {
  const pending = new Map<string, Promise<'active' | 'denied' | 'unavailable'>>();
  let closed = false;
  const identity = browserIdentity(auth);
  const hash = (value: string) => createHash('sha256').update(value).digest('hex');
  function recordFor(request: Request) {
    if (request.headers.has('authorization')) return undefined;
    const token = readGatewayCookie(request, gatewayCookieName(auth.origin, 'session', auth.cookiePrefix));
    return token ? state.read().sessions.find(record => record.hash === hash(token)) : undefined;
  }
  type Renewal = 'active' | 'denied' | 'unavailable';
  type Answer = Awaited<ReturnType<HostedAuthenticationProvider['renew']>>;
  const answer = (record: SavedGatewaySession): Promise<Answer> => record.sessionExpiresAt <= Date.now() ? Promise.resolve({ status: 'denied' }) : provider.renew(record.grant);
  /** An unreachable authority keeps a session that was confirmed within the outage grace; such a session changes nothing when the grace is over. */
  const outsideGrace = (record: SavedGatewaySession, result: Answer) => result.status === 'unavailable'
    && ((record.authorityConfirmedAt ?? 0) + outageGraceMs <= Date.now() || record.sessionExpiresAt <= Date.now());
  /** Applies the authority's answer about a session, as it was when asked, to the draft. */
  function applyRenewal(draft: { sessions: SavedGatewaySession[] }, record: SavedGatewaySession, result: Answer): Renewal {
    if (result.status === 'unavailable') {
      if (outsideGrace(record, result)) return 'unavailable';
      const graceEnd = (record.authorityConfirmedAt ?? 0) + outageGraceMs;
      const current = draft.sessions.find(value => value.hash === record.hash);
      if (!current || current.authorityConfirmedAt !== record.authorityConfirmedAt) return 'unavailable';
      current.grant.expiresAt = Math.max(current.grant.expiresAt, Math.min(current.sessionExpiresAt, graceEnd));
      return 'active';
    }
    const current = draft.sessions.find(value => value.hash === record.hash);
    if (!current) return 'denied';
    if (result.status !== 'active' || result.subject !== current.grant.subject || current.sessionExpiresAt <= Date.now()) {
      draft.sessions = draft.sessions.filter(value => value.hash !== record.hash); return 'denied';
    }
    current.sessionExpiresAt = Math.min(current.sessionExpiresAt, result.expiresAt!);
    if (current.grant.provider !== 'google') current.grant.authenticatedAt = result.authenticatedAt;
    current.grant.profile = result.profile;
    current.grant.expiresAt = Math.min(current.sessionExpiresAt, result.validUntil);
    current.authorityConfirmedAt = Date.now();
    return 'active';
  }
  async function renew(record: SavedGatewaySession): Promise<Renewal> {
    if (closed) return 'denied';
    const existing = pending.get(record.hash); if (existing) return existing;
    const operation = (async () => {
      const result = await answer(record);
      if (closed) return 'denied' as const;
      if (outsideGrace(record, result)) return 'unavailable' as const;
      return state.mutate(draft => applyRenewal(draft, record, result));
    })();
    pending.set(record.hash, operation);
    try { return await operation; } finally { pending.delete(record.hash); }
  }
  /**
   * Renews a group of sessions with one commit: every commit of the Relay runs alone and is followed by a publication to every
   * open page, so a commit per session made the periodic renewal of all sessions the largest share of the Relay's work.
   */
  function renewGroup(records: SavedGatewaySession[], beforeBatch?: () => Promise<void>): Promise<Map<string, Renewal>> {
    const group = records.filter(record => !pending.has(record.hash));
    const operation = (async () => {
      const answers: Array<[SavedGatewaySession, Answer]> = [];
      for (let index = 0; index < group.length && !closed; index += RENEWAL_CONCURRENCY) {
        await beforeBatch?.();
        const batch = group.slice(index, index + RENEWAL_CONCURRENCY);
        answers.push(...(await Promise.all(batch.map(answer))).map((result, offset) => [batch[offset]!, result] as [SavedGatewaySession, Answer]));
      }
      if (closed) return new Map<string, Renewal>(group.map(record => [record.hash, 'denied']));
      const changes = answers.filter(([record, result]) => !outsideGrace(record, result));
      const statuses = new Map<string, Renewal>(answers.map(([record]) => [record.hash, 'unavailable']));
      if (changes.length) await state.mutate(draft => { for (const [record, result] of changes) statuses.set(record.hash, applyRenewal(draft, record, result)); });
      return statuses;
    })();
    for (const record of group) {
      const status = operation.then(statuses => statuses.get(record.hash) ?? 'denied');
      void status.catch(() => undefined);
      pending.set(record.hash, status);
    }
    return operation.finally(() => { for (const record of group) pending.delete(record.hash); });
  }
  return {
    browserSession(request: Request) {
      const record = recordFor(request);
      return record?.id && record.browserId && !record.trustDisabled && !record.commandLine && record.sessionExpiresAt > Date.now() &&
        record.grant.expiresAt > Date.now() && identity.read(request) === record.browserId ? record : undefined;
    },
    async exchange(grant: HostedGrant, request?: Request, retainedBrowserId?: string): Promise<{ status: 'active'; token: string; grant: HostedGrant; expiresAt: number; browserCookie?: string } | { status: 'denied' | 'unavailable' | 'capacity' }> {
      if (!provider.persistent(grant)) return grant.provider === 'google' ? { status: 'denied' } : { status: 'active', token: grant.ticket, grant, expiresAt: grant.expiresAt };
      const result = await provider.renew(grant);
      if (closed) return { status: 'denied' };
      if (result.status !== 'active') return result;
      if (result.subject !== grant.subject) return { status: 'denied' };
      const prior = request ? recordFor(request) : undefined;
      const browserId = identity.read(request) ?? (validBrowserId(retainedBrowserId) ? retainedBrowserId : undefined) ?? (prior?.grant.subject === grant.subject ? prior.browserId : undefined) ?? identity.create();
      const token = randomBytes(32).toString('base64url');
      const sessionExpiresAt = Math.min(grant.sessionExpiresAt ?? 0, result.expiresAt!);
      const current: HostedGrant = { ...grant, profile: result.profile, expiresAt: Math.min(sessionExpiresAt, result.validUntil) };
      if (current.provider !== 'google') current.authenticatedAt = result.authenticatedAt;
      return state.mutate(draft => {
        draft.sessions = draft.sessions.filter(record => record.sessionExpiresAt > Date.now());
        if (draft.sessions.length >= 1024) return { status: 'capacity' as const };
        for (const tenant of draft.tenants) if (tenant.subject !== grant.subject && tenant.deviceGrants) {
          tenant.deviceGrants = tenant.deviceGrants.filter(entry => entry.browserId !== browserId);
        }
        // A pending prompt from a previous account must not recreate trust after the switch.
        for (const record of draft.sessions) if (record.browserId === browserId && record.grant.subject !== grant.subject) {
          delete record.trustedDevices;
          record.trustDisabled = true;
        }
        if (prior?.grant.subject === grant.subject && !prior.browserId) {
          const previous = draft.sessions.find(record => record.hash === prior.hash);
          if (previous) previous.browserId = browserId;
        }
        const now = Date.now();
        const activity = browserActivity([...draft.sessions
          .filter(record => record.grant.subject === grant.subject && record.browserId === browserId)
          .flatMap(record => record.activity ?? [record.lastSeenAt ?? 0]), now], now);
        draft.sessions.push({ browserId, activity, hash: hash(token), grant: current, sessionExpiresAt, authorityConfirmedAt: now,
          id: randomUUID(), createdAt: now, lastSeenAt: now, label: browserLabel(request?.headers.get('user-agent')) });
        return { status: 'active' as const, token, grant: current, expiresAt: sessionExpiresAt, browserCookie: identity.cookie(browserId) };
      });
    },
    async authenticate(request: Request, refresh = false): Promise<{ grant?: HostedGrant; unavailable?: boolean }> {
      const record = recordFor(request);
      if (record) {
        if (refresh || record.grant.expiresAt <= Date.now()) {
          const status = await renew(record);
          if (status !== 'active') return { unavailable: status === 'unavailable' };
        }
        if ((record.lastSeenAt ?? 0) < Date.now() - 60_000) await state.mutate(draft => { const current = draft.sessions.find(value => value.hash === record.hash); if (current) { current.lastSeenAt = Date.now(); current.activity = browserActivity([...(current.activity ?? []), current.lastSeenAt]); } });
        const current = recordFor(request);
        // A command line never counts as recently signed in, so sensitive changes stay with a browser.
        return current && current.grant.expiresAt > Date.now() ? { grant: current.commandLine ? { ...current.grant, authenticatedAt: 0 } : current.grant } : {};
      }
      const legacy = !durable ? provider.legacy(request) : undefined;
      return legacy && !legacy.continuation ? { grant: legacy } : {};
    },
    /** The device a request comes from: its browser's identity, or its own session when it has none (a command line, an old sign-in). */
    device(request: Request): string | undefined {
      const record = recordFor(request);
      return record && deviceOf(record);
    },
    /** Whether a device still holds a live session of the account. */
    signedIn(subject: string, device: string): boolean {
      const now = Date.now();
      return state.read().sessions.some(record => record.grant.subject === subject && record.sessionExpiresAt > now && deviceOf(record) === device);
    },
    expiresAt(request: Request, grant: HostedGrant) {
      return provider.persistent(grant) ? recordFor(request)?.grant.expiresAt ?? 0 : grant.expiresAt;
    },
    list(subject: string, request: Request) {
      const current = recordFor(request);
      return browserGroups(state.read().sessions.filter(record => record.grant.subject === subject && record.sessionExpiresAt > Date.now())
        .map(record => ({ ...record, id: record.id ?? managementId(record.hash) })), current?.hash);
    },
    async browserCookie(request: Request) {
      const record = recordFor(request);
      if (!record) return undefined;
      const id = record.browserId ?? await state.mutate(draft => {
        const current = draft.sessions.find(value => value.hash === record.hash);
        if (!current) return undefined;
        return current.browserId ??= identity.read(request) ?? identity.create();
      });
      return id ? identity.cookie(id) : undefined;
    },
    /** Revokes a browser's sessions of the account; `device` names the device they were, for what it kept (its push subscription). */
    async revoke(subject: string, id: string, request: Request): Promise<{ found: boolean; current: boolean; device?: string }> {
      const active = recordFor(request);
      return state.mutate(draft => { const target = draft.sessions.find(record => record.grant.subject === subject && (record.browserId ? `browser:${record.browserId}` : record.id ?? managementId(record.hash)) === id);
        if (!target) return {found:false,current:false};
        const matches = (record: SavedGatewaySession) => record.grant.subject === subject && (target.browserId ? record.browserId === target.browserId : record.hash === target.hash);
        draft.sessions = draft.sessions.filter(record => !matches(record));
        const tenant = draft.tenants.find(item => item.subject === subject);
        if (tenant?.deviceGrants) tenant.deviceGrants = tenant.deviceGrants.filter(entry => entry.browserId !== target.browserId);
        return {found:true,current:!!active && matches(active),device:deviceOf(target)};
      });
    },
    async revokeAll(subject: string) {
      await state.mutate(draft => {
        draft.sessions = draft.sessions.filter(record => record.grant.subject !== subject);
        for (const tenant of draft.tenants) if (tenant.subject === subject) delete tenant.deviceGrants;
      });
    },
    /**
     * A separate session for a command line the signed-in user approved in this browser: the same account and lifetime,
     * listed and revocable beside the browser's own sessions.
     */
    async clone(request: Request, label: string): Promise<{ token: string; expiresAt: number } | undefined> {
      const record = recordFor(request);
      if (!record || record.sessionExpiresAt <= Date.now()) return undefined;
      const token = randomBytes(32).toString('base64url'), now = Date.now();
      return state.mutate(draft => {
        draft.sessions = draft.sessions.filter(value => value.sessionExpiresAt > now);
        if (draft.sessions.length >= 1024) return undefined;
        draft.sessions.push({ browserId: identity.create(), activity: [now], hash: hash(token), grant: structuredClone(record.grant), sessionExpiresAt: record.sessionExpiresAt,
          ...(record.authorityConfirmedAt !== undefined ? { authorityConfirmedAt: record.authorityConfirmedAt } : {}), id: randomUUID(), createdAt: now, lastSeenAt: now, label, commandLine: true });
        return { token, expiresAt: record.sessionExpiresAt };
      });
    },
    async logout(request: Request) {
      const record = recordFor(request);
      if (record) await state.mutate(draft => { draft.sessions = draft.sessions.filter(value => value.hash !== record.hash); });
    },
    /** Renews every session: the authority is asked a few at a time, and each group of sessions is committed once. */
    async refreshAll(beforeBatch?: () => Promise<void>) {
      const records = [...state.read().sessions];
      for (let index = 0; index < records.length && !closed; index += RENEWAL_GROUP) await renewGroup(records.slice(index, index + RENEWAL_GROUP), beforeBatch);
    },
    close() { closed = true; },
  };
}

function managementId(hash: string) { return createHash('sha256').update('browser-management:' + hash).digest('hex'); }
/** The device a session belongs to: its browser, or the session itself when it has no browser identity. */
const deviceOf = (record: SavedGatewaySession): string => record.browserId ? `browser:${record.browserId}` : record.id ?? managementId(record.hash);
function browserLabel(agent?: string | null): string {
  const platform = /Android/.test(agent ?? '') ? 'Android' : /iPhone|iPad/.test(agent ?? '') ? 'iOS' : /Macintosh/.test(agent ?? '') ? 'Mac' : /Windows/.test(agent ?? '') ? 'Windows' : /Linux/.test(agent ?? '') ? 'Linux' : 'Device';
  const browser = /Edg(?:e|A|iOS)?\//.test(agent ?? '') ? 'Edge' : /Chrome\/|CriOS\//.test(agent ?? '') ? 'Chrome' : /Firefox\/|FxiOS\//.test(agent ?? '') ? 'Firefox' : /Safari\//.test(agent ?? '') ? 'Safari' : 'Browser';
  return platform + ' · ' + browser;
}

/** Backward-compatible entrypoint; all providers use the same session manager. */
export const createGatewaySessions = createHostedSessions;
