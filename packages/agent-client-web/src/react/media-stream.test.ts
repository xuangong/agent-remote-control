// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { hostMediaSource } from './MediaPlayer.js';
import { downloadMedia, openMediaStream, type MediaFileSource } from './media-stream.js';

function memory(size: number): MediaFileSource {
  const bytes = Uint8Array.from({ length: size }, (_, index) => index % 251);
  return { mediaType: 'video/mp4', byteLength: size, read: async (offset, length) => bytes.subarray(offset, offset + length) };
}
/** A page's service worker container whose worker answers the ping, or stays silent, and passes reads to the page. */
function container(answers: boolean) {
  const target = new EventTarget();
  const controller = { postMessage(message: { type: string }, [port]: MessagePort[]) { if (answers && message.type === 'media-stream-ping') port!.postMessage({ type: 'media-stream-pong' }); } };
  return Object.assign(target, { controller, startMessages: () => {}, read(token: string, offset: number, length: number) {
    return new Promise(resolve => {
      const channel = new MessageChannel();
      channel.port1.onmessage = event => { channel.port1.close(); resolve(event.data); };
      target.dispatchEvent(Object.assign(new Event('message'), { data: { type: 'media-stream-read', token, offset, length }, ports: [channel.port2] }));
    });
  } });
}

describe('the page side of media streaming', () => {
  it('opens a stream the worker serves, answers its reads and forgets it when closed', async () => {
    const worker = container(true);
    const stream = await openMediaStream(memory(1000), 'film one.mp4', worker as unknown as ServiceWorkerContainer);
    expect(stream?.url).toMatch(/^\/__media-stream\/[0-9a-f-]{36}\/film%20one\.mp4$/);
    const token = stream!.url.split('/')[2]!;
    const part = await worker.read(token, 990, 100) as { type: string; byteLength: number; bytes: ArrayBuffer };
    expect([part.type, part.byteLength, new Uint8Array(part.bytes).length, new Uint8Array(part.bytes)[0]]).toEqual(['media-stream-part', 1000, 10, 990 % 251]);
    stream!.close();
    expect(await worker.read(token, 0, 10)).toEqual({ type: 'media-stream-unknown' });
  });

  it('opens none without a worker that streams, and then downloads the file in parts with its progress', async () => {
    vi.useFakeTimers();
    const silent = openMediaStream(memory(10), 'a.mp4', container(false) as unknown as ServiceWorkerContainer);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(await silent).toBeUndefined();
    vi.useRealTimers();
    expect(await openMediaStream(memory(10), 'a.mp4', undefined)).toBeUndefined();
    const progress: number[] = [];
    const blob = await downloadMedia(memory(1000), loaded => progress.push(loaded), 400);
    expect([blob.size, blob.type, progress]).toEqual([1000, 'video/mp4', [400, 800, 1000]]);
  });

  it('on a first visit asks the installed worker to take the page, then streams through it', async () => {
    const page = container(true);
    const { controller } = page;
    const firstVisit = Object.assign(page, { controller: null as typeof controller | null, getRegistration: async () => ({ active: {
      postMessage(message: { type: string }) {
        if (message.type !== 'media-stream-claim') return;
        firstVisit.controller = controller;
        page.dispatchEvent(new Event('controllerchange'));
      } } }) });
    // A file over the 64 MiB a page downloads whole: only its size matters here.
    const film: MediaFileSource = { mediaType: 'video/mp4', byteLength: 100 * 1024 * 1024, read: async () => new Uint8Array(1) };
    const stream = await openMediaStream(film, 'film.mp4', firstVisit as unknown as ServiceWorkerContainer);
    expect(stream?.url).toMatch(/^\/__media-stream\/[0-9a-f-]{36}\/film\.mp4$/);
    stream!.close();
  });

  it('on a first visit whose worker is not installed yet, opens none', async () => {
    const page = Object.assign(container(true), { controller: null, getRegistration: async () => undefined });
    expect(await openMediaStream(memory(10), 'a.mp4', page as unknown as ServiceWorkerContainer)).toBeUndefined();
  });

  it('reads a Host file in parts of one version, and fails a part of another', async () => {
    const asked: [number, number][] = [];
    let version = 'v1';
    const source = hostMediaSource({ status: 'available', mediaType: 'video/mp4', byteLength: 10 * 1024 * 1024, version: 'v1', offset: 0, contentBase64: btoa('head') },
      async (offset, length) => { asked.push([offset, length]); return { status: 'available', mediaType: 'video/mp4', byteLength: 10 * 1024 * 1024, version, offset, contentBase64: btoa('part') }; });
    expect(new TextDecoder().decode(await source.read(0, 2))).toBe('he');
    expect(new TextDecoder().decode(await source.read(100, 8 * 1024 * 1024))).toBe('part');
    expect(asked).toEqual([[100, 4 * 1024 * 1024]]);
    version = 'v2';
    await expect(source.read(200, 10)).rejects.toThrow('The file changed while it played.');
  });
});
