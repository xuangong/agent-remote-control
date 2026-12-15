import { afterEach, describe, expect, it, vi } from 'vitest';
import { answerMediaStreamPing, parseRange, respondToMediaStream, type MediaStreamWorkerScope } from './media-stream-worker.js';
import { MEDIA_STREAM_ANSWER_BYTES, type MediaStreamPart, type MediaStreamRead } from './media-stream-messages.js';

const MiB = 1024 * 1024;
afterEach(() => { vi.useRealTimers(); });

/** A page holding one stream of `size` bytes, whose byte at `i` is `i % 251`, answering the worker as media-stream.ts does. */
function page(id: string, size: number, token = 'film', reads: MediaStreamRead[] = []) {
  return { id, reads, postMessage(message: unknown, [port]: Transferable[]) {
    const request = message as MediaStreamRead;
    reads.push(request);
    const reply = (part: MediaStreamPart) => (port as MessagePort).postMessage(part);
    if (request.token !== token) { reply({ type: 'media-stream-unknown' }); return; }
    const length = Math.max(0, Math.min(request.length, size - request.offset));
    const bytes = Uint8Array.from({ length }, (_, index) => (request.offset + index) % 251).buffer;
    reply({ type: 'media-stream-part', mediaType: 'video/mp4', byteLength: size, offset: request.offset, bytes });
  } };
}
function scope(...windows: ReturnType<typeof page>[]): MediaStreamWorkerScope {
  return { clients: { get: async id => windows.find(client => client.id === id), matchAll: async () => windows } };
}
async function fetchStream(worker: MediaStreamWorkerScope, range?: string, path = '/__media-stream/film/film.mp4', clientId = 'tab') {
  let answer: Promise<Response> | undefined;
  const handled = respondToMediaStream(worker, { clientId, request: new Request(`https://arc.test${path}`, range ? { headers: { range } } : {}), respondWith: response => { answer = response; } });
  return { handled, response: answer ? await answer : undefined };
}

describe('the service worker streams a Host media file to its player', () => {
  it('answers each Range with one part of at most 2 MiB, read by the page that opened the stream', async () => {
    const tab = page('tab', 100 * MiB);
    const worker = scope(tab);
    const probe = (await fetchStream(worker, 'bytes=0-1')).response!;
    expect(probe.status).toBe(206);
    expect(Object.fromEntries(['content-type', 'content-length', 'content-range', 'accept-ranges'].map(name => [name, probe.headers.get(name)])))
      .toEqual({ 'content-type': 'video/mp4', 'content-length': '2', 'content-range': `bytes 0-1/${100 * MiB}`, 'accept-ranges': 'bytes' });
    const open = (await fetchStream(worker, `bytes=${50 * MiB}-`)).response!;
    expect(open.headers.get('content-range')).toBe(`bytes ${50 * MiB}-${50 * MiB + MEDIA_STREAM_ANSWER_BYTES - 1}/${100 * MiB}`);
    expect(new Uint8Array(await open.arrayBuffer())[0]).toBe((50 * MiB) % 251);
    const whole = (await fetchStream(worker)).response!;
    expect(whole.status).toBe(206);
    expect(whole.headers.get('content-range')).toBe(`bytes 0-${MEDIA_STREAM_ANSWER_BYTES - 1}/${100 * MiB}`);
    expect(tab.reads.map(read => read.length)).toEqual([2, MEDIA_STREAM_ANSWER_BYTES, MEDIA_STREAM_ANSWER_BYTES]);
  });

  it('answers the last bytes, the end of the file and ranges past it as a player expects', async () => {
    const worker = scope(page('tab', 1000));
    expect((await fetchStream(worker, 'bytes=-100')).response!.headers.get('content-range')).toBe('bytes 900-999/1000');
    expect((await fetchStream(worker, 'bytes=990-2000')).response!.headers.get('content-range')).toBe('bytes 990-999/1000');
    const past = (await fetchStream(worker, 'bytes=1000-')).response!;
    expect([past.status, past.headers.get('content-range')]).toEqual([416, 'bytes */1000']);
    expect((await fetchStream(worker, 'bytes=5-1')).response!.status).toBe(416);
  });

  it('asks another window when the requesting one does not hold the stream, and leaves every other address alone', async () => {
    const other = page('other', 1000, 'other-film');
    const opener = page('opener', 1000);
    const worker = scope(other, opener);
    expect((await fetchStream(worker, 'bytes=0-9', '/__media-stream/film/a.mp4', 'other')).response!.status).toBe(206);
    expect((await fetchStream(worker, 'bytes=0-9', '/__media-stream/gone/a.mp4', 'other')).response!.status).toBe(404);
    expect((await fetchStream(worker, undefined, '/assets/app.js')).handled).toBe(false);
  });

  it('fails the part when the page that opened the stream never answers', async () => {
    vi.useFakeTimers();
    const silent = { id: 'tab', postMessage: () => {} };
    let answer: Promise<Response> | undefined;
    respondToMediaStream(scope(silent as unknown as ReturnType<typeof page>), { clientId: 'tab', request: new Request('https://arc.test/__media-stream/film/a.mp4', { headers: { range: 'bytes=0-' } }), respondWith: response => { answer = response; } });
    await vi.advanceTimersByTimeAsync(30_000);
    expect((await answer!).status).toBe(502);
  });

  it('reads Range headers, tells a page it streams, and takes a first-visit page that asks', async () => {
    expect([parseRange(null), parseRange('bytes=0-1'), parseRange('bytes=10-'), parseRange('bytes=-5'), parseRange('bytes=-'), parseRange('items=0-1')])
      .toEqual([undefined, { start: 0, end: 1 }, { start: 10 }, { start: -5 }, 'invalid', 'invalid']);
    const answered: unknown[] = [];
    expect(answerMediaStreamPing({ data: { type: 'media-stream-ping' }, ports: [{ postMessage: (message: unknown) => answered.push(message) } as unknown as MessagePort] })).toBe(true);
    expect(answerMediaStreamPing({ data: { type: 'other' }, ports: [] })).toBe(false);
    // A first-visit page asks the worker to take it; a worker given no way to claim answers nothing.
    const claim = vi.fn(async () => {});
    await answerMediaStreamPing({ data: { type: 'media-stream-claim' }, ports: [] }, claim);
    expect(claim).toHaveBeenCalledOnce();
    expect(answerMediaStreamPing({ data: { type: 'media-stream-claim' }, ports: [] })).toBe(false);
    expect(answered).toEqual([{ type: 'media-stream-pong' }]);
  });
});
