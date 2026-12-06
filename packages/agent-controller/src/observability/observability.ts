import { createHash } from 'node:crypto';
import { freemem, loadavg, totalmem } from 'node:os';
import { join } from 'node:path';
import { installWaitObserver } from '@orchardworks/agent-provider-sdk';
import { isSessionIncidentReport, type HostFlapping, type SessionIncident, type SessionIncidentSummary, type SessionRequestSummary, type StaleInteraction, type SyncSlow, type PresenceAbnormalReport, type ApprovalRefusal } from '@orchardworks/agent-remote-protocol';
import { buildIncident, type IncidentDraft } from './incident-record.js';
import { createIncidentStore, type IncidentStore } from './incident-store.js';
import { createRequestScope, runInRequest, type RequestScope } from './request-scope.js';
import { createWaitRegistry, type WaitRegistry } from './pending-waits.js';
import { createWatchdog, type WatchdogTimer } from './watchdog.js';

/**
 * Observability: every open and send is a request with stages and pending waits; a request that fails or hangs leaves an incident record.
 *
 * Contract.
 * - B1 `observeRequest` runs a request inside its scope, watches it for a hang, and when it finishes emits one summary (`session_open_completed` or
 *   `session_send_completed`), appends its line to the open log, and for a failure captures an incident. Its result and its error are the request's own.
 * - B2 A capture starts after the outcome is known and is never awaited by the request; each source of facts has its own bound (`FACT_BOUND_MS`), and any failure of a source, of the
 *   store or of the sink is swallowed: capture can never delay or change a recovery.
 * - B3 A hang (a request open past its deadline: open 20 s, takeover 45 s, send 30 s) captures once, names the waits still pending, and leaves the request alone.
 * - B4 An unexpected native exit and a manual report capture too; a manual report of a request already captured is answered with that record. A report of an answer
 *   refused as stale (`interaction`) is a `stale_interaction` record that holds what the page held beside what the session holds, and is not matched to an earlier request.
 * - B5 The facts of a session come from the Controller's own state through `IncidentFactSource`; a digest names the session, its ids never reach a record.
 * - B6 Host routes `/remote/incidents`, `/remote/incidents/stats`, `/remote/incidents/<id>` answer the owner's reads, and `POST /remote/incidents` a manual report.
 *
 * Ports: the clock, the watchdog timer, the fact source and the summary sink.
 */
export const FACT_BOUND_MS = 2000;
export const REQUEST_DEADLINES_MS = { session_attach: 20_000, session_create: 60_000, takeover: 45_000, send: 30_000 } as const;
const RECENT_REQUESTS = 100;

export const sessionRefOf = (nativeSessionId: string): string => createHash('sha256').update(nativeSessionId).digest('hex').slice(0, 16);

export interface IncidentTarget { requestId?: string; sessionRef?: string; providerId?: string; agentId?: string; nativeSessionId?: string }
export interface IncidentFactSource {
  session?(target: IncidentTarget): Promise<SessionIncident['session'] | undefined> | SessionIncident['session'] | undefined;
  nativeProcess?(target: IncidentTarget): Promise<{ nativeProcess?: SessionIncident['nativeProcess']; otherWriters?: SessionIncident['otherWriters'] } | undefined>;
  extensions?(target: IncidentTarget): Promise<SessionIncident['extensions'] | undefined> | SessionIncident['extensions'] | undefined;
  provider?(target: IncidentTarget): Promise<SessionIncident['provider'] | undefined> | SessionIncident['provider'] | undefined;
}
export interface Verdict { ok: boolean; code?: string; stage?: string }
export interface RequestInput { requestId: string; operation: SessionRequestSummary['operation']; providerId?: string; nativeSessionId?: string; agentId?: string }

export interface ObservabilityOptions {
  stateDir: string; controllerVersion: string;
  now?: () => number; timer?: WatchdogTimer; scanMs?: number; facts?: IncidentFactSource;
  emit?: (summary: SessionRequestSummary) => void;
  machine?: () => SessionIncident['machine'];
  deadlines?: Partial<Record<SessionRequestSummary['operation'], number>>;
}
export interface Observability {
  readonly waits: WaitRegistry;
  readonly store: IncidentStore;
  observeRequest<T>(input: RequestInput, work: () => Promise<T>, judge: (outcome: { value: T } | { error: unknown }) => Verdict): Promise<T>;
  captureNativeExit(target: IncidentTarget): void;
  /** A session the Controller keeps warm failed to resume until its cap: one record naming the session. */
  captureWarmFailed(target: IncidentTarget): void;
  /** A runtime's dispose did not finish and its process was ended by force: one record with the session's pending waits and the machine's load. */
  captureDisposeForced(target: IncidentTarget): void;
  /** The person's choice for a chain was refused: one record with its code and what the refusal depended on, never the request. */
  captureApprovalRefused(session: { providerId: string; nativeSessionId: string }, refusal: ApprovalRefusal & { code: string }): void;
  /** The uplink dropped again and again within a short window: one record with the counts by reason and the machine's load. */
  captureHostFlapping(flapping: HostFlapping): void;
  noteUplinkDisconnect(reason: string): void;
  control(request: { method: string; path: string; body?: string }): Promise<{ status: number; body: string }> | undefined;
  dispose(): void;
}

const json = (status: number, value: unknown) => ({ status, body: JSON.stringify(value) });
const wait = (ms: number) => new Promise<undefined>(resolve => { const timer = setTimeout(() => resolve(undefined), ms); timer.unref?.(); });
const bounded = <T>(work: (() => Promise<T> | T) | undefined): Promise<T | undefined> => work
  ? Promise.race([Promise.resolve().then(work).catch(() => undefined), wait(FACT_BOUND_MS)]) : Promise.resolve(undefined);

export function createObservability(options: ObservabilityOptions): Observability {
  const now = options.now ?? Date.now;
  const store = createIncidentStore({ dir: join(options.stateDir, 'incidents'), now });
  const waits = createWaitRegistry(now);
  const facts = options.facts ?? {};
  const disconnects: Array<{ at: number; reason: string }> = [];
  const recent = new Map<string, { summary: SessionRequestSummary; scope: RequestScope; stoppedAt?: string }>();
  const deadlines = { ...REQUEST_DEADLINES_MS, ...options.deadlines };
  const machine = options.machine ?? (() => ({ loadAverage: loadavg().map(value => Math.round(value * 100) / 100).slice(0, 3), freeMemoryRatio: Math.round(freemem() / Math.max(1, totalmem()) * 1000) / 1000,
    controllerRssBytes: process.memoryUsage().rss }));
  installWaitObserver(waits.observe);

  async function capture(trigger: SessionIncident['trigger'], code: string, scope: RequestScope | undefined, extra: { presence?: PresenceAbnormalReport; syncSlow?: SyncSlow; flapping?: HostFlapping; stoppedAt?: string; target?: IncidentTarget; manual?: boolean; interaction?: StaleInteraction; approval?: ApprovalRefusal } = {}): Promise<SessionIncidentSummary | undefined> {
    try {
      const target: IncidentTarget = { ...(scope ? { requestId: scope.requestId, sessionRef: scope.sessionRef, providerId: scope.providerId, agentId: scope.agentId, nativeSessionId: scope.nativeSessionId } : {}), ...extra.target };
      const [session, process, extensions, provider] = await Promise.all([bounded(() => facts.session?.(target)), bounded(() => facts.nativeProcess?.(target)), bounded(() => facts.extensions?.(target)), bounded(() => facts.provider?.(target))]);
      const stoppedAt = extra.stoppedAt ?? scope?.stages.running() ?? scope?.stages.records().find(stage => stage.outcome !== 'ok')?.name;
      const draft: IncidentDraft = { id: store.newId(), trigger, capturedAt: now(), code, ...(scope?.requestId ? { requestId: scope.requestId } : target.requestId ? { requestId: target.requestId } : {}),
        ...(scope ? { operation: scope.operation } : {}), ...(target.sessionRef ? { sessionRef: target.sessionRef } : {}), ...(target.providerId ? { providerId: target.providerId } : {}),
        ...(stoppedAt ? { stoppedAt } : {}), ...(scope ? { totalMs: Math.max(0, now() - scope.startedAt), stages: scope.stages.records(), timeline: scope.timeline } : {}),
        pendingWaits: waits.snapshot({ ...(target.requestId ? { requestId: target.requestId } : {}), ...(target.sessionRef ? { sessionRef: target.sessionRef } : {}) }),
        ...(session || scope?.startBackoff ? { session: { pendingInteractionIds: [], ...session, ...(scope?.startBackoff ? { startBackoff: true } : {}) } } : {}), ...(process?.nativeProcess ? { nativeProcess: process.nativeProcess } : {}), ...(process?.otherWriters ? { otherWriters: process.otherWriters } : {}),
        uplinkDisconnects: disconnects.slice(-10), ...(scope?.extensions ?? extensions ? { extensions: scope?.extensions ?? extensions } : {}), controller: { version: options.controllerVersion }, ...(provider ? { provider } : {}), ...(extra.interaction ? { interaction: extra.interaction } : {}), ...(extra.approval ? { approval: extra.approval } : {}), ...(extra.flapping ? { flapping: extra.flapping } : {}), ...(extra.syncSlow ? { syncSlow: extra.syncSlow } : {}), ...(extra.presence ? { presence: extra.presence } : {}), machine: machine() };
      const incident = buildIncident(draft);
      const written = await store.write(incident, { manual: extra.manual });
      return written.repeated ? (await store.list()).find(row => row.id === written.id) : (await store.list()).find(row => row.id === incident.id);
    } catch { return undefined; }
  }

  const watchdog = createWatchdog({ now, scanMs: options.scanMs, timer: options.timer, deadlineOf: scope => deadlines[scope.operation],
    onHang(scope) {
      scope.timeline.push({ atMs: Math.max(0, now() - scope.startedAt), event: 'watchdog_hang' });
      void store.recordOpen({ t: 'hang', id: scope.requestId, op: scope.operation, at: now() }).catch(() => undefined);
      void capture('hang', scope.operation === 'send' ? 'send_hung' : 'open_hung', scope);
    } });

  function finish(scope: RequestScope, verdict: Verdict): void {
    const stoppedAt = verdict.ok ? undefined : verdict.stage ?? scope.stages.records().find(stage => stage.outcome === 'failed' || stage.outcome === 'timeout')?.name;
    const summary: SessionRequestSummary = { event: scope.operation === 'send' ? 'session_send_completed' : 'session_open_completed', requestId: scope.requestId, operation: scope.operation,
      outcome: verdict.ok ? 'ok' : 'failed', ...(verdict.code ? { code: verdict.code } : {}), totalMs: Math.max(0, now() - scope.startedAt), stages: scope.stages.records(),
      ...(scope.sessionRef ? { sessionRef: scope.sessionRef } : {}), ...(scope.providerId ? { providerId: scope.providerId } : {}), ...(scope.hung ? { hang: true as const } : {}), at: now() };
    try { options.emit?.(summary); } catch { /* A sink that fails changes nothing. */ }
    recent.set(scope.requestId, { summary, scope, ...(stoppedAt ? { stoppedAt } : {}) });
    if (recent.size > RECENT_REQUESTS) recent.delete(recent.keys().next().value!);
    // An open that never started the native session found it resident: a warm hit.
    const warm = verdict.ok && scope.operation === 'session_attach' && !summary.stages.some(stage => stage.name === 'open' || stage.name === 'start');
    void store.recordOpen({ t: 'done', id: scope.requestId, op: scope.operation, ok: verdict.ok, ms: summary.totalMs, at: summary.at, ...(verdict.code ? { code: verdict.code } : {}), ...(scope.hung ? { hung: true as const } : {}), ...(warm ? { warm: true as const } : {}) }).catch(() => undefined);
    if (!verdict.ok) void capture(scope.operation === 'send' ? 'send_failed' : 'open_failed', verdict.code ?? 'session_attach_failed', scope, { ...(stoppedAt ? { stoppedAt } : {}) });
  }

  return {
    waits, store,
    async observeRequest(input, work, judge) {
      const scope = createRequestScope({ requestId: input.requestId, operation: input.operation, ...(input.providerId ? { providerId: input.providerId } : {}),
        ...(input.nativeSessionId ? { nativeSessionId: input.nativeSessionId, sessionRef: sessionRefOf(input.nativeSessionId) } : {}), ...(input.agentId ? { agentId: input.agentId } : {}) }, now);
      scope.timeline.push({ atMs: 0, event: 'request_started' });
      const unwatch = watchdog.watch(scope);
      let verdict: Verdict = { ok: false };
      try {
        const value = await runInRequest(scope, work);
        verdict = judge({ value });
        return value;
      } catch (error) {
        verdict = judge({ error });
        throw error;
      } finally {
        unwatch();
        scope.timeline.push({ atMs: Math.max(0, now() - scope.startedAt), event: verdict.ok ? 'request_completed' : 'request_failed' });
        try { finish(scope, verdict); } catch { /* Observation cannot change the request. */ }
      }
    },
    captureNativeExit(target) { void capture('native_exit', 'native_exited', undefined, { target }); },
    captureWarmFailed(target) { void capture('warm_failed', 'warm_resume_failed', undefined, { target }); },
    captureDisposeForced(target) { void capture('dispose_forced', 'dispose_forced', undefined, { target }); },
    captureApprovalRefused(session, { code, ...approval }) {
      void capture('approval_refused', code, undefined, { approval, target: { providerId: session.providerId, nativeSessionId: session.nativeSessionId, sessionRef: sessionRefOf(session.nativeSessionId) } });
    },
    captureHostFlapping(flapping) { void capture('host_flapping', 'host_flapping', undefined, { flapping }); },
    noteUplinkDisconnect(reason) { disconnects.push({ at: now(), reason: reason.slice(0, 200) }); if (disconnects.length > 20) disconnects.shift(); },
    control(request) {
      const url = new URL(request.path, 'http://agent-host.local');
      if (!url.pathname.startsWith('/remote/incidents')) return undefined;
      return (async () => {
        if (request.method === 'GET' && url.pathname === '/remote/incidents') return json(200, { incidents: await store.list() });
        if (request.method === 'GET' && url.pathname === '/remote/incidents/stats') return json(200, await store.stats());
        const id = /^\/remote\/incidents\/(inc-[a-z0-9-]{8,60})$/.exec(url.pathname)?.[1];
        if (request.method === 'GET' && id) {
          const incident = await store.read(id);
          return incident ? json(200, incident) : json(404, { code: 'incident_unknown', error: 'No such incident on this Host.' });
        }
        if (request.method === 'POST' && url.pathname === '/remote/incidents') {
          let report: unknown;
          try { report = JSON.parse(request.body ?? ''); } catch { report = undefined; }
          if (!isSessionIncidentReport(report)) return json(400, { code: 'invalid_request', error: 'A request id is required.' });
          if (report.interaction) {
            const stale = await capture('stale_interaction', 'interaction_stale', undefined, { manual: true, interaction: report.interaction,
              target: { requestId: report.requestId, ...(report.sessionRef ? { sessionRef: report.sessionRef } : {}), ...(report.agentId ? { agentId: report.agentId } : {}) } });
            return stale ? json(200, stale) : json(503, { code: 'incident_unavailable', error: 'The report could not be recorded.' });
          }
          if (report.presence) {
            // The Relay found a bot's presence abnormal; the record is metadata only (`PresenceAbnormalReport`).
            const abnormal = await capture('presence_abnormal', 'bot_presence_abnormal', undefined, { manual: true, presence: report.presence,
              target: { requestId: report.requestId, ...(report.sessionRef ? { sessionRef: report.sessionRef } : {}), ...(report.agentId ? { agentId: report.agentId } : {}) } });
            return abnormal ? json(200, abnormal) : json(503, { code: 'incident_unavailable', error: 'The report could not be recorded.' });
          }
          if (report.syncSlow) {
            const slow = await capture('sync_slow', 'sync_slow', undefined, { manual: true, syncSlow: report.syncSlow,
              target: { requestId: report.requestId, ...(report.sessionRef ? { sessionRef: report.sessionRef } : {}), ...(report.agentId ? { agentId: report.agentId } : {}) } });
            return slow ? json(200, slow) : json(503, { code: 'incident_unavailable', error: 'The report could not be recorded.' });
          }
          const known = await store.forRequest(report.requestId);
          if (known) return json(200, (await store.list()).find(row => row.id === known.id));
          const earlier = recent.get(report.requestId);
          const summary = await capture('manual', 'reported', earlier?.scope, { manual: true, ...(earlier?.stoppedAt ? { stoppedAt: earlier.stoppedAt } : {}),
            target: { requestId: report.requestId, ...(report.sessionRef ? { sessionRef: report.sessionRef } : {}) } });
          return summary ? json(200, summary) : json(503, { code: 'incident_unavailable', error: 'The report could not be recorded.' });
        }
        return json(400, { code: 'invalid_request', error: 'Remote Host request is invalid.' });
      })();
    },
    dispose() { installWaitObserver(undefined); },
  };
}
