import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketServer } from 'ws';
import { SqlJournalStore } from '@orchardworks/agent-remote-journal-sqlite';
import { openNodeJournalDatabase, type NodeJournalDatabase } from '@orchardworks/agent-remote-journal-sqlite/node';
import { createHmac } from 'node:crypto';
import { join } from 'node:path';
import { FileAttachmentStorage } from './attachment-storage.js';
import { BROKER_MAX_FRAME_BYTES, PortableAttachmentStore, createHostedRelay, createHostJournals, type HostJournals, hostedAuthStorageIdentity, hostedRecordEncodingCosts, isPreviewDomain, migrateLegacyNodeState, resolveHostedAuth, type HostedAuthOptions, type HostJournalsOptions, type HostedRelayOptions } from '@orchardworks/agent-relay-core';
import { openGatewayState } from './gateway-state.js';
import { commitWithArchives, openBoardArchiveFile, type BoardArchiveFile } from './board-archive-file.js';
import { openGatewayDiagnostics } from './gateway-diagnostics.js';
import { InvalidHttpRequest, relaySocket, rejectUpgrade, webRequest, writeResponse } from './remote-host-broker.js';
import { previewSocket } from './preview-socket.js';

export type GatewayRelayOptions = HostedAuthOptions & {
  previewOrigin?: string;
  previewDomain?: string;
  maxTenants?: number;
  stateFile?: string;
  /** Where Host session journals are stored (a SQLite file); absent, no Controller is granted journals. Needs `stateFile`. */
  journalFile?: string;
  /** Safety bounds of the journal service (bytes per session and per Host, live-only items); absent, the service's defaults. For a test or a smoke run that needs a quota to bite. */
  journalLimits?: HostJournalsOptions['limits'];
  keyLifetimeMs?: number;
  servePage?(request: IncomingMessage, response: ServerResponse): Promise<boolean>;
  /** Trusted runtime composition only; production entrypoints do not install authentication interceptors. */
  requestInterceptor?: GatewayRelayRequestInterceptor;
  disableDeviceTrust?: boolean;
  recentAuthentication?: HostedRelayOptions['recentAuthentication'];
  windowChangesWaitMs?: HostedRelayOptions['windowChangesWaitMs'];
  controllerReleases?: HostedRelayOptions['controllerReleases'];
  authorityOutageGraceMs?: HostedRelayOptions['authorityOutageGraceMs'];
  /** Wakes the Relay at its next lease, grant or challenge expiry; tests install one they advance by hand. */
  scheduler?: HostedRelayOptions['scheduler'];
  brokerScheduler?: HostedRelayOptions['brokerScheduler'];
  /** The largest durable Relay state, in bytes. Defaults to 64 MiB; a test sets a small one to reach the ceiling cheaply. */
  maxStateBytes?: number;
  /** Trusted equivalent transport origins; production entrypoints do not configure aliases. */
  originAliases?: readonly string[];
  /** Web Push reminders: the VAPID key pair and subject; absent, the Relay sends no pushes. */
  push?: HostedRelayOptions['push'];
  onPushProblem?: HostedRelayOptions['onPushProblem'];
}
export type GatewayRelayRequestInterceptor = (request: Request, dispatch: (request: Request) => Promise<Response | undefined>) => Promise<Response | undefined>;
export function createGatewayRelay(options: GatewayRelayOptions) {
  const auth = resolveHostedAuth(options);
  if (options.journalFile && !options.stateFile) throw new Error('Session journals need a state file: journals are kept only beside durable Relay state.');
  const originAliases = new Set(options.originAliases ?? []);
  for (const origin of originAliases) {
    const alias = new URL(origin);
    if (alias.origin !== origin || alias.protocol !== new URL(auth.origin).protocol) throw new Error('Relay aliases must be explicit origins using the Relay protocol.');
  }
  const protocols = new WeakMap<IncomingMessage, string | undefined>();
  const websockets = new WebSocketServer({ noServer: true, maxPayload: BROKER_MAX_FRAME_BYTES,
    handleProtocols(offered, request) { return protocols.has(request) ? protocols.get(request) ?? false : offered.values().next().value ?? false; } });
  let runtime: ReturnType<typeof createHostedRelay> | undefined;
  let storage: ReturnType<typeof openGatewayState> | undefined;
  let archiveStorage: BoardArchiveFile | undefined;
  let journalDatabase: NodeJournalDatabase | undefined;
  const clientAddresses = new WeakMap<Request, string>();
  let previewOrigin = options.previewOrigin;
  function requestUrl(request: IncomingMessage) {
    const candidate = new URL(auth.origin).protocol + '//' + request.headers.host;
    const alias = originAliases.has(candidate.toLowerCase());
    const selected = alias ? auth.origin : isPreviewDomain(candidate, options.previewDomain, auth.origin) ? candidate : [auth.origin, previewOrigin].filter((value): value is string => !!value).find(value => new URL(value).host === request.headers.host);
    if (!selected) throw new InvalidHttpRequest();
    const path = request.url ?? '/';
    if (alias && (!path.startsWith('/') || path.startsWith('//') || path.includes('\\'))) throw new InvalidHttpRequest();
    const url = new URL(path, selected);
    if (url.origin !== selected) throw new InvalidHttpRequest();
    return url;
  }
  function forwardRequest(request: IncomingMessage, body: boolean, signal?: AbortSignal): Request {
    const forwarded = webRequest(request, requestUrl(request), body, signal);
    const origin = forwarded.headers.get('origin');
    if (origin && originAliases.has(origin.toLowerCase())) forwarded.headers.set('origin', auth.origin);
    return forwarded;
  }
  const server = createServer((request, response) => {
    void (async () => {
      if (!runtime) throw new Error('Relay is starting.');
      const abort = new AbortController();
      response.once('close', () => abort.abort()); request.once('aborted', () => abort.abort());
      const forwarded = forwardRequest(request, true, abort.signal);
      clientAddresses.set(forwarded, request.socket.remoteAddress ?? 'unknown');
      const dispatch = (input: Request) => runtime!.fetch(input);
      const result = await options.requestInterceptor?.(forwarded, dispatch) ?? await dispatch(forwarded);
      if (result) return writeResponse(response, result);
      response.setHeader('cache-control', 'no-store'); response.setHeader('referrer-policy', 'no-referrer'); response.setHeader('x-content-type-options', 'nosniff');
      if (await options.servePage?.(request, response)) return;
      response.writeHead(404, { 'content-type': 'application/json' }); response.end(JSON.stringify({ code: 'route_not_found', error: 'This route is unavailable. Check the URL and refresh the page.' }));
    })().catch(error => {
      if (response.headersSent) response.destroy();
      else { response.writeHead(error instanceof InvalidHttpRequest ? 400 : 503, { 'content-type': 'application/json', 'cache-control': 'no-store' }); response.end(JSON.stringify({ error: 'Relay request failed.' })); }
    });
  });
  server.requestTimeout = 15_000; server.headersTimeout = 10_000;
  server.on('upgrade', (request, socket, head) => {
    void (async () => {
      if (!runtime) return rejectUpgrade(socket, 503);
      const forwarded = forwardRequest(request, false);
      const preview = await runtime.preparePreviewUpgrade(forwarded);
      if (preview) {
        if (preview instanceof Response) return rejectUpgrade(socket, preview.status);
        protocols.set(request, preview.protocol);
        websockets.handleUpgrade(request, socket, head, client => preview.accept(previewSocket(client))); return;
      }
      const prepared = await runtime.prepareUpgrade(forwarded);
      if (!prepared || prepared instanceof Response) return rejectUpgrade(socket, prepared?.status ?? 404);
      websockets.handleUpgrade(request, socket, head, client => prepared.accept(relaySocket(client)));
    })().catch(error => rejectUpgrade(socket, error instanceof InvalidHttpRequest ? 400 : 503));
  });
  return {
    server,
    async listen(port: number, host = '127.0.0.1') {
      // The state lock comes first, so a second Relay started on the same directory fails before it touches the live journal
      // database; the journal database is then opened and its head index loaded before the server accepts a connection, so no
      // Host registers and no browser opens a session while the gate does not know which sessions are journal-served. The state
      // is keyed by the origin, so an origin whose port the system picks can be opened only once the server listens.
      const originKnown = new URL(auth.origin).port !== '0';
      let journalService: HostJournals | undefined;
      let listening = false;
      const openDurableParts = async () => {
        if (options.stateFile) {
          storage = openGatewayState(options.stateFile, auth.secret, hostedAuthStorageIdentity(auth), options.maxStateBytes);
          // The bots' board archives have a file of their own, which a Relay without archives never opens (bot-board.md K6).
          archiveStorage = openBoardArchiveFile(options.stateFile, auth);
        }
        if (!options.journalFile) return;
        journalDatabase = await openNodeJournalDatabase(options.journalFile);
        journalService = createHostJournals({ store: new SqlJournalStore(journalDatabase), ...(options.journalLimits ? { limits: options.journalLimits } : {}) });
        await journalService.loadAllServed();
      };
      try {
        if (originKnown) await openDurableParts();
        await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(port, host, () => { server.off('error', reject); resolve(); }); });
        listening = true;
        const address = server.address() as AddressInfo;
        if (!originKnown) { const origin = new URL(auth.origin); origin.port = String(address.port); auth.origin = origin.origin; }
        if (previewOrigin && new URL(previewOrigin).port === '0') { const preview = new URL(previewOrigin); preview.port = String(address.port); previewOrigin = preview.origin; }
        if (!originKnown) await openDurableParts();
        const initial = storage ? migrateLegacyNodeState(storage.initial, auth) : undefined;
        runtime = createHostedRelay({ ...auth, disableDeviceTrust: options.disableDeviceTrust, previewOrigin, previewDomain: options.previewDomain, clientAddress: request => clientAddresses.get(request) ?? 'unknown', maxTenants: options.maxTenants, keyLifetimeMs: options.keyLifetimeMs, recentAuthentication: options.recentAuthentication, windowChangesWaitMs: options.windowChangesWaitMs, ...(options.scheduler ? { scheduler: options.scheduler } : {}), ...(options.brokerScheduler ? { brokerScheduler: options.brokerScheduler } : {}), ...(options.controllerReleases ? { controllerReleases: options.controllerReleases } : {}), ...(options.authorityOutageGraceMs !== undefined ? { authorityOutageGraceMs: options.authorityOutageGraceMs } : {}),
          ...(options.push ? { push: options.push } : {}), ...(options.onPushProblem ? { onPushProblem: options.onPushProblem } : {}),
          ...(storage ? { successionEnrollment: true, successionEncodingCosts: { ...hostedRecordEncodingCosts(auth), acceptsSnapshot: storage.acceptsSnapshot } } : {}),
          ...(options.stateFile ? { diagnosticStorage: openGatewayDiagnostics(options.stateFile, auth) } : {}),
          // The files bots attach to messages: a directory beside the state file for each account; in memory without one.
          ...(options.stateFile ? { attachments: (namespace: string) => new PortableAttachmentStore(new FileAttachmentStorage(join(options.stateFile + '.attachments', createHmac('sha256', auth.secret).update(JSON.stringify([auth.origin, auth.issuer, namespace])).digest('hex')))) } : {}),
          ...(journalService ? { journalService } : {}),
          ...(storage ? { storage: { initial, boardArchives: { initial: archiveStorage!.initial }, commit: (value, archives) => commitWithArchives(storage!, archiveStorage!, value, archives),
            close: () => { storage!.close(); archiveStorage!.close(); } } } : {}) });
        return { port: address.port, url: auth.origin };
      } catch (error) {
        storage?.close(); storage = undefined; archiveStorage?.close(); archiveStorage = undefined; journalDatabase?.close(); journalDatabase = undefined;
        if (listening) server.close();
        throw error;
      }
    },
    async close() {
      await runtime?.close();
      for (const client of websockets.clients) client.terminate();
      await new Promise<void>(resolve => websockets.close(() => resolve()));
      storage?.close(); journalDatabase?.close(); journalDatabase = undefined; server.closeAllConnections();
      if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}
