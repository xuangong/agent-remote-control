import { MEDIA_STREAM_ANSWER_BYTES, MEDIA_STREAM_PATH, type MediaStreamPart, type MediaStreamRead } from '../media-stream-messages.js';

/** An audio or video file the page can read in parts. */
export interface MediaFileSource {
  readonly mediaType: string;
  readonly byteLength: number;
  /** The bytes from `offset`, at most `length`; fewer at the end of the file. */
  read(offset: number, length: number): Promise<Uint8Array>;
}

/** How long the service worker may take to say it streams media before the page downloads instead. */
const PING_DEADLINE_MS = 1_500;

const streams = new Map<string, MediaFileSource>();
const listening = new WeakSet<object>();
const checked = new WeakMap<object, Promise<boolean>>();

/**
 * Opens a stream of `source` the app's service worker serves at its own address, so a player asks for the parts it needs as it
 * plays and seeks. There is none when no service worker of a build that streams controls the page: a development build, a
 * browser without service workers, or a first visit whose worker is not installed yet or does not take the page; the caller downloads the
 * file then.
 */
export async function openMediaStream(source: MediaFileSource, name: string, container = typeof navigator === 'undefined' ? undefined : navigator.serviceWorker): Promise<{ url: string; close(): void } | undefined> {
  const controller = container?.controller ?? (container ? await adopt(container) : undefined);
  if (!container || !controller) return undefined;
  listen(container);
  if (!checked.has(controller)) checked.set(controller, ping(controller));
  if (!await checked.get(controller)) return undefined;
  const token = crypto.randomUUID();
  streams.set(token, source);
  return { url: `${MEDIA_STREAM_PATH}${token}/${encodeURIComponent(name)}`, close: () => { streams.delete(token); } };
}

/** Reads the whole file in parts of at most `partBytes`, telling how much has arrived. */
export async function downloadMedia(source: MediaFileSource, onProgress: (loaded: number) => void, partBytes = 4 * 1024 * 1024, signal?: AbortSignal): Promise<Blob> {
  const parts: BlobPart[] = [];
  let loaded = 0;
  while (loaded < source.byteLength) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const part = await source.read(loaded, Math.min(partBytes, source.byteLength - loaded));
    if (!part.byteLength) throw new Error('The file ended early.');
    parts.push(part as Uint8Array<ArrayBuffer>);
    loaded += part.byteLength;
    onProgress(loaded);
  }
  return new Blob(parts, { type: source.mediaType });
}

/**
 * On a first visit the app's worker is installed but does not control the page: the page asks it to (`media-stream-claim`) and waits
 * for it, at most `PING_DEADLINE_MS`. No worker, or none that answers, leaves the page as it was.
 */
async function adopt(container: ServiceWorkerContainer): Promise<ServiceWorker | undefined> {
  const active = (await container.getRegistration?.().catch(() => undefined))?.active;
  if (!active) return undefined;
  return new Promise(resolve => {
    const done = () => { clearTimeout(timer); container.removeEventListener('controllerchange', done); resolve(container.controller ?? undefined); };
    const timer = setTimeout(done, PING_DEADLINE_MS);
    container.addEventListener('controllerchange', done);
    active.postMessage({ type: 'media-stream-claim' });
  });
}

function ping(controller: ServiceWorker): Promise<boolean> {
  return new Promise(resolve => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => { channel.port1.close(); resolve(false); }, PING_DEADLINE_MS);
    channel.port1.onmessage = event => { clearTimeout(timer); channel.port1.close(); resolve((event.data as { type?: unknown } | null)?.type === 'media-stream-pong'); };
    controller.postMessage({ type: 'media-stream-ping' }, [channel.port2]);
  });
}

function listen(container: ServiceWorkerContainer): void {
  if (listening.has(container)) return;
  listening.add(container);
  container.addEventListener('message', event => {
    const request = event.data as MediaStreamRead | null;
    const port = event.ports[0];
    if (request?.type !== 'media-stream-read' || !port) return;
    const source = streams.get(request.token);
    const reply = (part: MediaStreamPart, transfer: Transferable[] = []) => port.postMessage(part, transfer);
    if (!source) { reply({ type: 'media-stream-unknown' }); return; }
    source.read(request.offset, Math.min(request.length, MEDIA_STREAM_ANSWER_BYTES)).then(bytes => {
      const copy = bytes.slice().buffer;
      reply({ type: 'media-stream-part', mediaType: source.mediaType, byteLength: source.byteLength, offset: request.offset, bytes: copy }, [copy]);
    }, (error: unknown) => reply({ type: 'media-stream-failed', reason: error instanceof Error ? error.message : 'The file could not be read.' }));
  });
  // A listener added with addEventListener receives nothing until the page starts the worker's messages.
  container.startMessages();
}
