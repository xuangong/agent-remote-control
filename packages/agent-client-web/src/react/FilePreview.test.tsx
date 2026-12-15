// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { render, rerender } from '../test/setup.js';
import { FilePreview } from './FilePreview.js';
import { FilePreviewContext, type FilePreviewRequest } from './FilePreviewContext.js';
import { FILE_FRAME_MESSAGE, FILE_FRAME_PATH, FILE_FRAME_SANDBOX } from '@orchardworks/agent-remote-protocol';
import type { ResourceBinding, ResourceResponseState } from '@orchardworks/agent-remote-protocol';

vi.mock('./usePreviewVisibility.js', () => ({ usePreviewVisibility: () => {} }));
vi.mock('./ReadOnlyCode.js', () => ({ default: ({ text }: { text: string }) => <pre>{text}</pre> }));
afterEach(() => { vi.useRealTimers(); });

function request(scopeKey: string, read: () => Promise<ResourceResponseState>): FilePreviewRequest {
  return { locator: './file.ts', context: { scopeKey, bindings: [], resources: {},
    resolveResource: async locator => ({ locator, resourceId: scopeKey, status: 'available' }), requestResource: read } };
}
function contents(text: string): ResourceResponseState {
  return { status: 'available', byteLength: text.length, mediaType: 'text/plain', sha256: 'digest', contentBase64: btoa(text) };
}

it('ignores a slow response after switching to another file', async () => {
  let finish!: (value: ResourceResponseState) => void;
  const first = request('slow-file', () => new Promise(resolve => { finish = resolve; }));
  const second = request('fast-file', async () => contents('current file'));
  const container = await render(<FilePreview request={first} onClose={() => {}} />);
  await rerender(container, <FilePreview request={second} onClose={() => {}} />);
  await expect.poll(() => container.textContent).toContain('current file');
  await act(async () => finish(contents('obsolete file')));
  expect(container.textContent).not.toContain('obsolete file');
});

it('times out without applying late bytes and retries with a fresh resolution', async () => {
  vi.useFakeTimers();
  let finish!: (value: ResourceResponseState) => void;
  let resolutions = 0;
  let read = () => new Promise<ResourceResponseState>(resolve => { finish = resolve; });
  const base = request('timeout-file', () => read());
  const input: FilePreviewRequest = { ...base, context: { ...base.context,
    resolveResource: async locator => ({ locator, resourceId: `timeout-${++resolutions}`, status: 'available' } as ResourceBinding) } };
  const container = await render(<FilePreview request={input} onClose={() => {}} />);
  await act(async () => vi.advanceTimersByTimeAsync(20_000));
  expect(container.textContent).toContain('timed out');
  await act(async () => finish(contents('late content')));
  expect(container.textContent).not.toContain('late content');
  read = async () => contents('retried content');
  await act(async () => Array.from(container.querySelectorAll('button')).find(button => button.textContent === 'Retry')!.click());
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(resolutions).toBe(2);
  expect(container.textContent).toContain('retried content');
});

it('offers the owner to allow the folder of a file outside the conversation instead of a Retry that would not help, and then reads it', async () => {
  let allowed = false;
  const asked: Array<{ allowFolder?: true } | undefined> = [];
  const input: FilePreviewRequest = { locator: '/elsewhere/notes.txt', context: { scopeKey: 'outside-file', bindings: [], resources: {},
    resolveResource: async (locator, _source, options) => { asked.push(options); if (options?.allowFolder) allowed = true;
      return { locator, resourceId: `outside-${asked.length}`, status: 'available' } as ResourceBinding; },
    requestResource: async () => allowed ? contents('allowed notes') : { status: 'unavailable', code: 'outside_conversation',
      reason: 'This file is outside the folders of this conversation on this computer: /work/app.' } } };
  const container = await render(<FilePreview request={input} onClose={() => {}} />);
  await expect.poll(() => container.textContent).toContain('outside the folders of this conversation on this computer: /work/app.');
  const buttons = () => Array.from(container.querySelectorAll('[role="alert"] button')).map(button => button.textContent);
  expect(buttons()).toEqual(['Allow this folder']);
  expect(container.textContent).toContain('Only the owner of this computer can allow it.');
  await act(async () => Array.from(container.querySelectorAll('button')).find(button => button.textContent === 'Allow this folder')!.click());
  await expect.poll(() => container.textContent).toContain('allowed notes');
  expect(asked.filter(options => options?.allowFolder)).toHaveLength(1);
});

it('offers nothing for a place the computer never shares, and shows why the Host refused to allow a folder, without buttons', async () => {
  const never = request('never-shared', async () => ({ status: 'unavailable', code: 'never_shared', reason: 'This file is in a place this computer never shares.' }));
  const first = await render(<FilePreview request={never} onClose={() => {}} />);
  await expect.poll(() => first.textContent).toContain('never shares');
  expect(first.querySelectorAll('[role="alert"] button')).toHaveLength(0);

  const input: FilePreviewRequest = { locator: '/home/person/top.txt', context: { scopeKey: 'refused-allow', bindings: [], resources: {},
    resolveResource: async (locator, _source, options) => {
      if (options?.allowFolder) throw Object.assign(new Error('This folder holds far more than one conversation\'s files, so it cannot be allowed.'), { code: 'folder_not_allowed' });
      return { locator, resourceId: 'refused-allow', status: 'available' } as ResourceBinding;
    },
    requestResource: async () => ({ status: 'unavailable', code: 'outside_conversation', reason: 'This file is outside the folders of this conversation on this computer: /work.' }) } };
  const second = await render(<FilePreview request={input} onClose={() => {}} />);
  await expect.poll(() => second.textContent).toContain('outside the folders');
  await act(async () => Array.from(second.querySelectorAll('button')).find(button => button.textContent === 'Allow this folder')!.click());
  await expect.poll(() => second.textContent).toContain('cannot be allowed');
  expect(second.querySelectorAll('[role="alert"] button')).toHaveLength(0);
});

it('keeps Retry for a file that may still appear, said in the page\'s own words', async () => {
  const input = request('missing-file', async () => ({ status: 'unavailable', code: 'missing', reason: 'Host words that the page replaces.' }));
  const container = await render(<FilePreview request={input} onClose={() => {}} />);
  await expect.poll(() => container.textContent).toContain('This file is not on the computer. It may have been moved or deleted, or not written yet.');
  expect(container.textContent).not.toContain('Host words');
  expect(Array.from(container.querySelectorAll('[role="alert"] button')).map(button => button.textContent)).toEqual(['Retry']);
});

function htmlRequest(page: string): { input: FilePreviewRequest; resolved: string[] } {
  const files: Record<string, ResourceResponseState> = {
    './report.html': { status: 'available', byteLength: page.length, mediaType: 'text/html', sha256: 'page', contentBase64: btoa(page) },
    './chart.png': { status: 'available', byteLength: 8, mediaType: 'image/png', sha256: 'chart', contentBase64: 'iVBORw0KGgo=' },
  };
  const resolved: string[] = [];
  return { resolved, input: { locator: './report.html', context: { scopeKey: `html-${page.length}`, bindings: [], resources: {},
    resolveResource: async locator => { resolved.push(locator); return { locator, resourceId: `html-${page.length}-${locator}`, status: 'available' } as ResourceBinding; },
    requestResource: async binding => files[binding.locator.replace(/^(?:\.\/)+/, './')]! } } };
}
const page = '<!doctype html><h1>Report</h1><img src="./chart.png" alt="Chart"><a href="./main.ts">Main</a><script>document.body.dataset.ran = "yes"</script>';

it('runs an HTML file with its scripts in the file frame, and opens its local links in the file preview', async () => {
  const { input, resolved } = htmlRequest(page);
  const opened: FilePreviewRequest[] = [];
  const container = await render(<FilePreviewContext.Provider value={{ open: request => opened.push(request) }}><FilePreview request={input} onClose={() => {}} /></FilePreviewContext.Provider>);
  await expect.poll(() => container.querySelector('iframe')).not.toBeNull();
  const frame = container.querySelector('iframe')!;
  expect(frame.getAttribute('src')).toBe(FILE_FRAME_PATH);
  expect(frame.getAttribute('sandbox')).toBe(FILE_FRAME_SANDBOX);
  expect(FILE_FRAME_SANDBOX).not.toContain('allow-same-origin');
  expect(FILE_FRAME_SANDBOX).not.toContain('allow-top-navigation');
  expect(frame.hidden).toBe(true);
  const sent: unknown[] = [];
  frame.contentWindow!.postMessage = (message: unknown) => { sent.push(message); };
  const fromFrame = (data: unknown, source: Window | null = frame.contentWindow) => act(async () => { window.dispatchEvent(new MessageEvent('message', { data, source })); });
  await fromFrame({ type: FILE_FRAME_MESSAGE, state: 'ready' }, window);
  expect(frame.hidden).toBe(true);
  await fromFrame({ type: FILE_FRAME_MESSAGE, state: 'ready' });
  await expect.poll(() => sent.length).toBe(1);
  expect(frame.hidden).toBe(false);
  const copy = (sent[0] as { type: string; html: string });
  expect(copy.type).toBe(FILE_FRAME_MESSAGE);
  expect(copy.html).toContain('document.body.dataset.ran = "yes"');
  expect(copy.html).toContain('src="data:image/png;base64,iVBORw0KGgo="');
  expect(copy.html).toContain('data-agent-file-link="./main.ts"');
  // Relative to the HTML file, as Markdown previews resolve their images.
  expect(resolved).toContain('././chart.png');
  await fromFrame({ type: FILE_FRAME_MESSAGE, state: 'ready' });
  expect(sent).toHaveLength(1);
  await fromFrame({ type: FILE_FRAME_MESSAGE, open: './main.ts' });
  expect(opened.map(request => [request.locator, request.sourceLocator])).toEqual([['./main.ts', './report.html']]);
  expect(container.querySelector('[aria-label="Wrap lines"]')).toBeNull();
  await act(async () => (container.querySelector('[aria-label="Show HTML source"]') as HTMLButtonElement).click());
  expect(container.querySelector('iframe')).toBeNull();
  expect(container.querySelector('pre')!.textContent).toBe(page);
  expect(container.querySelector('[aria-label="Show rendered HTML"]')).not.toBeNull();
});

it('shows a static copy without scripts where the website does not serve the file frame', async () => {
  vi.useFakeTimers();
  const { input } = htmlRequest(`${page}<!-- static -->`);
  const container = await render(<FilePreview request={input} onClose={() => {}} />);
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  const frame = container.querySelector('iframe')!;
  expect(frame.getAttribute('src')).toBe(FILE_FRAME_PATH);
  await act(async () => { frame.dispatchEvent(new Event('load')); await vi.advanceTimersByTimeAsync(1_000); });
  const fallback = container.querySelector('iframe')!;
  expect(fallback.hasAttribute('src')).toBe(false);
  expect(fallback.getAttribute('sandbox')).toBe('allow-popups allow-popups-to-escape-sandbox');
  const copy = fallback.getAttribute('srcdoc')!;
  expect(copy).toContain('<h1>Report</h1>');
  expect(copy).not.toContain('<script');
  expect(copy).not.toContain('data-agent-file-link');
});

it('plays video and audio the Host sent in the viewer, and says so with a retry when the device cannot decode it', async () => {
  URL.createObjectURL ??= () => 'blob:media';
  URL.revokeObjectURL ??= () => {};
  const media = (mediaType: string): ResourceResponseState => ({ status: 'available', byteLength: 4, mediaType, sha256: mediaType, contentBase64: btoa('\0\0\0\0') });
  let reads = 0;
  const video = request('video-file', async () => { reads++; return media('video/mp4'); });
  const container = await render(<FilePreview request={{ ...video, locator: './clip.mp4' }} onClose={() => {}} />);
  await expect.poll(() => container.querySelector('video')).not.toBeNull();
  const player = container.querySelector('video')!;
  expect(player.getAttribute('aria-label')).toBe('Video: clip.mp4');
  expect(player.hasAttribute('controls')).toBe(true);
  expect(player.getAttribute('src')).toMatch(/^blob:/);
  await act(async () => player.dispatchEvent(new Event('error')));
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('cannot be played');
  await act(async () => Array.from(container.querySelectorAll('button')).find(button => button.textContent === 'Retry')!.click());
  await expect.poll(() => container.querySelector('video')).not.toBeNull();
  expect(reads).toBe(2);

  const audio = request('audio-file', async () => media('audio/mpeg'));
  await rerender(container, <FilePreview request={{ ...audio, locator: './song.mp3' }} onClose={() => {}} />);
  await expect.poll(() => container.querySelector('audio')?.getAttribute('aria-label')).toBe('Audio: song.mp3');
});

it('reads audio and video in parts when the Host reads parts, and any other file whole', async () => {
  URL.createObjectURL ??= () => 'blob:media';
  URL.revokeObjectURL ??= () => {};
  const ranges: [string, number, number][] = [];
  const wholeReads: string[] = [];
  const base = request('ranged-file', async () => { wholeReads.push('read'); return contents('plain text'); });
  const film = btoa('\0'.repeat(100));
  const context = { ...base.context, readRange: async (locator: string, _source: string | undefined, offset: number, length: number) => {
    ranges.push([locator, offset, length]);
    return locator.endsWith('.mp4')
      ? { status: 'available' as const, mediaType: 'video/mp4', byteLength: 100, version: 'v1', offset, contentBase64: film }
      : { status: 'unavailable' as const, reason: 'Local resource is not audio or video.' };
  } };
  const container = await render(<FilePreview request={{ ...base, locator: './film.mp4', context }} onClose={() => {}} />);
  await expect.poll(() => container.querySelector('video')?.getAttribute('aria-label')).toBe('Video: film.mp4');
  expect(container.textContent).toContain('100 bytes');
  expect(wholeReads).toEqual([]);
  // The film is in its first part: the player reads nothing more.
  await expect.poll(() => container.querySelector('video')?.getAttribute('src')).toMatch(/^blob:/);
  expect(ranges).toEqual([['./film.mp4', 0, 64 * 1024]]);

  // Any other name is read whole, without asking for parts.
  await rerender(container, <FilePreview request={{ ...base, locator: './notes.txt', context }} onClose={() => {}} />);
  await expect.poll(() => container.textContent).toContain('plain text');
  expect(wholeReads).toEqual(['read']);
  expect(ranges).toHaveLength(1);
  // A media name whose bytes are not media, and a Controller from before ranged reads, are read whole.
  await rerender(container, <FilePreview request={{ ...base, locator: './not-really.mp3', context }} onClose={() => {}} />);
  await expect.poll(() => wholeReads.length).toBe(2);
  const older = { ...context, readRange: async () => { throw new Error('unsupported_command'); } };
  await rerender(container, <FilePreview request={{ ...base, locator: './old.mp4', context: older }} onClose={() => {}} />);
  await expect.poll(() => wholeReads.length).toBe(3);
});

it('says plainly when media is over 512 MiB, or over 64 MiB where nothing streams, and reads none of it', async () => {
  const ranges: number[] = [];
  const base = request('large-media', async () => contents('never read'));
  const answer = (locator: string, offset: number) => locator.includes('huge')
    ? { status: 'unavailable' as const, reason: 'Local media exceeds the 512 MiB limit.', code: 'too_large' as const }
    : { status: 'available' as const, mediaType: 'video/mp4', byteLength: 65 * 1024 * 1024, version: 'v1', offset, contentBase64: btoa('\0\0\0\0') };
  const context = { ...base.context, readRange: async (locator: string, _source: string | undefined, offset: number) => { ranges.push(offset); return answer(locator, offset); } };
  const container = await render(<FilePreview request={{ ...base, locator: './huge.mp4', context }} onClose={() => {}} />);
  await expect.poll(() => container.querySelector('[role="alert"]')?.textContent).toContain('over 512 MiB');
  await rerender(container, <FilePreview request={{ ...base, locator: './long.mp4', context }} onClose={() => {}} />);
  await expect.poll(() => container.querySelector('[role="alert"]')?.textContent).toContain('over 64 MiB');
  expect(container.querySelector('video')).toBeNull();
  expect(ranges).toEqual([0, 0]);
});
