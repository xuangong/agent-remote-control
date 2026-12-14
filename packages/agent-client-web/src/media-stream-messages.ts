/**
 * The messages between a page that streams a Host media file and the app's service worker. The page names each stream by a
 * random token under `MEDIA_STREAM_PATH`; the worker answers the player's Range requests on that address by asking the page
 * for the bytes, which the page reads from the Host in parts.
 */
export const MEDIA_STREAM_PATH = '/__media-stream/';
/** The most bytes one answer to the player carries: a part the Host sends in one read. */
export const MEDIA_STREAM_ANSWER_BYTES = 2 * 1024 * 1024;

export interface MediaStreamPing { readonly type: 'media-stream-ping' }
export interface MediaStreamPong { readonly type: 'media-stream-pong' }
export interface MediaStreamRead { readonly type: 'media-stream-read'; readonly token: string; readonly offset: number; readonly length: number }
/** The page's answer: the bytes from `offset` (fewer at the end of the file), or why there are none; `unknown` when the token is not the page's. */
export type MediaStreamPart =
  | { readonly type: 'media-stream-part'; readonly mediaType: string; readonly byteLength: number; readonly offset: number; readonly bytes: ArrayBuffer }
  | { readonly type: 'media-stream-failed'; readonly reason: string }
  | { readonly type: 'media-stream-unknown' };
