/**
 * The service worker's half of media streaming: it answers a player's requests for a stream's address (`MEDIA_STREAM_PATH`) with the
 * part each Range asks for, at most `MEDIA_STREAM_ANSWER_BYTES`, read by the page that opened the stream. A player asks again for
 * what it still needs, so a long video starts after its first parts and seeks without the rest. The worker keeps no bytes.
 * The page's types know no worker scope, so the few it uses are typed here.
 */
import { MEDIA_STREAM_ANSWER_BYTES, MEDIA_STREAM_PATH, type MediaStreamPart, type MediaStreamRead } from './media-stream-messages.js';

export { MEDIA_STREAM_PATH } from './media-stream-messages.js';

interface StreamClient { readonly id: string; postMessage(message: unknown, transfer: Transferable[]): void }
export interface MediaStreamWorkerScope {
  readonly clients: { get(id: string): Promise<StreamClient | undefined>; matchAll(options: { type: 'window' }): Promise<readonly StreamClient[]> };
}
export interface MediaStreamFetch {
  readonly request: Request;
  readonly clientId?: string;
  respondWith(response: Promise<Response>): void;
}
export interface MediaStreamMessage {
  readonly data: unknown;
  readonly ports: readonly MessagePort[];
}

/** How long a page may take to read one part from the Host before the player is told the stream failed. */
const PART_DEADLINE_MS = 30_000;
const OTHER_PAGE_DEADLINE_MS = 2_000;

/** Answers a stream request, and says whether it was one. */
export function respondToMediaStream(scope: MediaStreamWorkerScope, event: MediaStreamFetch): boolean {
  const url = new URL(event.request.url);
  if (!url.pathname.startsWith(MEDIA_STREAM_PATH) || event.request.method !== 'GET') return false;
  const token = url.pathname.slice(MEDIA_STREAM_PATH.length).split('/', 1)[0] ?? '';
  event.respondWith(answer(scope, event.clientId, token, event.request.headers.get('range')));
  return true;
}

/**
 * Answers the page that asks whether this worker streams media, and says whether it was asked. A page this worker does not control
 * yet (the first visit, before any reload) asks it to take the page (`media-stream-claim`), so its first video streams too.
 */
export function answerMediaStreamPing(event: MediaStreamMessage, claim?: () => Promise<void>): boolean | Promise<void> {
  const type = (event.data as { type?: unknown } | null)?.type;
  if (type === 'media-stream-claim' && claim) return claim();
  if (type !== 'media-stream-ping') return false;
  event.ports[0]?.postMessage({ type: 'media-stream-pong' });
  return true;
}

/** The first and last byte a Range header asks for; the last is open when it names none. */
export function parseRange(header: string | null): { start: number; end?: number } | 'invalid' | undefined {
  if (!header) return undefined;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match || (!match[1] && !match[2])) return 'invalid';
  if (!match[1]) return { start: -Number(match[2]) };
  const start = Number(match[1]);
  const end = match[2] ? Number(match[2]) : undefined;
  return end !== undefined && end < start ? 'invalid' : { start, ...(end !== undefined ? { end } : {}) };
}

async function answer(scope: MediaStreamWorkerScope, clientId: string | undefined, token: string, header: string | null): Promise<Response> {
  const range = parseRange(header);
  if (range === 'invalid') return new Response(null, { status: 416 });
  // A suffix range ("the last N bytes") needs the size first: the first part says it.
  let start = range && range.start >= 0 ? range.start : 0;
  let first = await read(scope, clientId, { type: 'media-stream-read', token, offset: start, length: partLength(range, start) });
  if (first.type !== 'media-stream-part') return failure(first);
  if (range && range.start < 0) {
    start = Math.max(0, first.byteLength + range.start);
    first = await read(scope, clientId, { type: 'media-stream-read', token, offset: start, length: Math.min(-range.start, MEDIA_STREAM_ANSWER_BYTES) });
    if (first.type !== 'media-stream-part') return failure(first);
  }
  const size = first.byteLength;
  if (start >= size) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } });
  const end = start + first.bytes.byteLength - 1;
  return new Response(first.bytes, { status: 206, headers: {
    'content-type': first.mediaType, 'content-length': String(first.bytes.byteLength),
    'content-range': `bytes ${start}-${end}/${size}`, 'accept-ranges': 'bytes', 'cache-control': 'no-store',
  } });
}

function partLength(range: { start: number; end?: number } | undefined, start: number): number {
  return range?.end !== undefined ? Math.min(range.end - start + 1, MEDIA_STREAM_ANSWER_BYTES) : MEDIA_STREAM_ANSWER_BYTES;
}

function failure(part: MediaStreamPart): Response {
  return part.type === 'media-stream-unknown' ? new Response(null, { status: 404 }) : new Response(part.type === 'media-stream-failed' ? part.reason : null, { status: 502 });
}

/** Asks the page that opened the stream, or else every window, for one part; the first page that holds the token answers. */
async function read(scope: MediaStreamWorkerScope, clientId: string | undefined, request: MediaStreamRead): Promise<MediaStreamPart> {
  const own = clientId ? await scope.clients.get(clientId) : undefined;
  const candidates = own ? [own, ...(await scope.clients.matchAll({ type: 'window' })).filter(client => client.id !== own.id)]
    : await scope.clients.matchAll({ type: 'window' });
  for (const client of candidates) {
    // A page that opened no stream may run an older build that never answers, so it is given little time.
    const part = await ask(client, request, client === own);
    if (part.type !== 'media-stream-unknown') return part;
  }
  return { type: 'media-stream-unknown' };
}

function ask(client: StreamClient, request: MediaStreamRead, opener: boolean): Promise<MediaStreamPart> {
  return new Promise(resolve => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => { channel.port1.close(); resolve(opener ? { type: 'media-stream-failed', reason: 'The page did not answer.' } : { type: 'media-stream-unknown' }); }, opener ? PART_DEADLINE_MS : OTHER_PAGE_DEADLINE_MS);
    channel.port1.onmessage = event => { clearTimeout(timer); channel.port1.close(); resolve(event.data as MediaStreamPart); };
    client.postMessage(request, [channel.port2]);
  });
}
