import { useEffect, useState } from 'react';
import type { ResourceRangeState } from '@orchardworks/agent-remote-protocol';
import { useTranslate } from './locale.js';
import { downloadMedia, openMediaStream, type MediaFileSource } from './media-stream.js';

/** The part of a Host file the viewer reads first: enough to know it is media, and its type and size. */
export const MEDIA_PROBE_BYTES = 64 * 1024;
/**
 * The largest file the viewer downloads whole where nothing streams: a phone's page holds it all in memory, and a few hundred
 * MiB can end a tab on an iPhone.
 */
export const MEDIA_DOWNLOAD_MAX_BYTES = 64 * 1024 * 1024;
/** The most bytes one read of a Host file asks for. */
const HOST_PART_BYTES = 4 * 1024 * 1024;

/** A Host media file read in parts through `readRange`, from the answer to its first read; a part of another version fails. */
export function hostMediaSource(first: Extract<ResourceRangeState, { status: 'available' }>,
  readRange: (offset: number, length: number) => Promise<ResourceRangeState>): MediaFileSource {
  const head = decode(first.contentBase64);
  return {
    mediaType: first.mediaType, byteLength: first.byteLength,
    async read(offset, length) {
      // The player's first questions fall in the part already read.
      if (offset === first.offset && length <= head.byteLength) return head.subarray(0, length);
      const part = await readRange(offset, Math.min(length, HOST_PART_BYTES));
      if (part.status !== 'available') throw new Error(part.reason);
      if (part.version !== first.version) throw new Error('The file changed while it played. Retry to play it again.');
      return decode(part.contentBase64);
    },
  };
}

/** Media the Host sent whole. */
export function memoryMediaSource(mediaType: string, contentBase64: string): MediaFileSource & { readonly whole: Blob } {
  const bytes = decode(contentBase64);
  return { mediaType, byteLength: bytes.byteLength, whole: new Blob([bytes], { type: mediaType }),
    read: async (offset, length) => bytes.subarray(offset, offset + length) };
}

function decode(base64: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(base64), character => character.charCodeAt(0));
}

/**
 * Plays a Host audio or video file in the page, so the player never leaves the app. A file sent whole plays from memory; a larger
 * one streams through the service worker, which answers the player's Range requests with parts read from the Host, so it starts
 * after its first parts and seeks without the rest. Where no service worker streams, a file of up to `MEDIA_DOWNLOAD_MAX_BYTES`
 * downloads first, with its progress; a larger one is not read, and says why. Media the device cannot decode is reported, and the
 * preview says so with its Retry.
 */
export function MediaPlayer({ kind, label, name, source, onUnplayable }: {
  readonly kind: 'video' | 'audio'; readonly label: string; readonly name: string; readonly source: MediaFileSource & { readonly whole?: Blob };
  /** The media cannot play here: the device cannot decode it, or the words say why. */
  readonly onUnplayable: (reason?: string) => void;
}) {
  const t = useTranslate();
  const [url, setUrl] = useState<string>();
  const [downloaded, setDownloaded] = useState<number>();
  const [ready, setReady] = useState(false);
  const [buffered, setBuffered] = useState(0);
  useEffect(() => {
    let current = true;
    let release = () => {};
    const abort = new AbortController();
    if (source.whole) {
      const value = URL.createObjectURL(source.whole);
      setUrl(value);
      return () => URL.revokeObjectURL(value);
    }
    void openMediaStream(source, name).then(stream => {
      if (!current) { stream?.close(); return; }
      if (stream) { release = stream.close; setUrl(stream.url); return; }
      if (source.byteLength > MEDIA_DOWNLOAD_MAX_BYTES) { onUnplayable(t('timeline.file.mediaNeedsStreaming')); return; }
      setDownloaded(0);
      return downloadMedia(source, loaded => { if (current) setDownloaded(loaded); }, HOST_PART_BYTES, abort.signal).then(blob => {
        if (!current) return;
        const value = URL.createObjectURL(blob);
        release = () => URL.revokeObjectURL(value);
        setUrl(value);
      });
    }).catch((error: unknown) => { if (current) onUnplayable(error instanceof Error ? error.message : undefined); });
    return () => { current = false; abort.abort(); release(); };
  }, [source, name]);
  const percent = (part: number) => Math.min(100, Math.floor(part / source.byteLength * 100));
  const status = !url && downloaded !== undefined ? <p className="agent-file-media-status" role="status">
    <progress max={source.byteLength} value={downloaded} aria-label={t('timeline.file.mediaDownloading', { percent: percent(downloaded) })} />
    {t('timeline.file.mediaDownloading', { percent: percent(downloaded) })}</p>
    : !ready ? <p className="agent-file-media-status" role="status">{t('timeline.file.mediaLoading')}</p>
    : !source.whole && buffered < 100 ? <p className="agent-file-media-status" role="status">{t('timeline.file.mediaBuffered', { percent: buffered })}</p> : null;
  if (!url) return <div className="agent-file-media-frame">{status}</div>;
  const common = { className: 'agent-file-media', src: url, controls: true, preload: 'metadata', 'aria-label': label, onError: () => onUnplayable(),
    onLoadedMetadata: () => setReady(true),
    onProgress: (event: { currentTarget: HTMLMediaElement }) => {
      const media = event.currentTarget;
      if (media.buffered.length && Number.isFinite(media.duration) && media.duration > 0) setBuffered(Math.floor(media.buffered.end(media.buffered.length - 1) / media.duration * 100));
    } } as const;
  return <div className="agent-file-media-frame">
    {kind === 'video' ? <video {...common} playsInline /> : <audio {...common} />}
    {status}
  </div>;
}
