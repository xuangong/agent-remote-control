// @vitest-environment jsdom
import { act } from 'react';
import { beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { ResourceResponseState } from '@orchardworks/agent-remote-protocol';
import { render, rerender } from '../test/setup.js';
import { AgentTimeline } from './AgentTimeline.js';
import { createReplicaState } from '@orchardworks/agent-client';
import { preloadPreviews } from './lazy-previews.js';

// The previews are a chunk the page warms when idle; a test opens them as a settled page would.
beforeAll(() => preloadPreviews());

const binding = { locator: 'native-image:cached', resourceId: 'picture', status: 'available' as const };
const bytes = { status: 'available' as const, mediaType: 'image/png', byteLength: 1, sha256: 'picture', contentBase64: 'AA==' };
function snapshot(epoch: string, loaded = true) {
  const base = createReplicaState();
  return { ...base, resources: loaded ? { picture: bytes } : {}, timeline: { ...base.timeline, epoch, initialized: true, entries: [{
    providerId: 'test', seqStart: 1, seqEnd: 1, sourceSeqRanges: [], collapsed: [], resources: [binding],
    timestamp: '2026-10-11T00:00:00Z', item: { type: 'assistant_message' as const, text: '![Cached diagram](native-image:cached)' },
  }] } };
}

beforeEach(() => {
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value(this: HTMLDialogElement) { this.open = true; } });
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value(this: HTMLDialogElement) { this.open = false; } });
});

it('renders and opens cached Markdown images without live resource actions or duplicate attachments', async () => {
  const container = await render(<AgentTimeline state={snapshot('cached-inline')} />);
  expect(container.querySelector('.agent-message img')?.getAttribute('src')).toBe('data:image/png;base64,AA==');
  expect(container.querySelectorAll('img')).toHaveLength(1);
  expect(container.querySelector('.agent-resources')).toBeNull();
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Open image: Cached diagram"]')!.click());
  expect(document.querySelector('dialog[aria-label="Image preview"] img')?.getAttribute('src')).toBe('data:image/png;base64,AA==');
});

it('waits as loading for live resource actions before loading uncached image bytes, never saying it is unavailable', async () => {
  const current = snapshot('cached-missing', false);
  const request = vi.fn(async () => bytes);
  const resolve = vi.fn(async () => binding);
  const view = (live: boolean) => <AgentTimeline state={current}
    onResourceResolve={live ? resolve : undefined} onResourceRequest={live ? request : undefined} />;
  const container = await render(view(false));
  // Before the conversation can read, the image waits as loading: it never says it is unavailable.
  expect(container.querySelector('[data-image-state="loading"]')).not.toBeNull();
  expect(container.querySelector('[role="img"], .agent-markdown-image-error')).toBeNull();
  expect(container.querySelector('img')).toBeNull();
  expect(resolve).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalled();
  await rerender(container, view(true));
  expect(container.querySelector('.agent-message img')?.getAttribute('src')).toBe('data:image/png;base64,AA==');
  expect(resolve).not.toHaveBeenCalled();
  expect(request).toHaveBeenCalledOnce();
});

it('does not let an in-flight live request populate a display-only preview after authority is removed', async () => {
  const current = snapshot('cached-retired', false);
  let finish!: (detail: ResourceResponseState) => void;
  const request = vi.fn(() => new Promise<ResourceResponseState>(resolve => { finish = resolve; }));
  const view = (live: boolean) => <AgentTimeline state={current}
    onResourceResolve={live ? async () => binding : undefined} onResourceRequest={live ? request : undefined} />;
  const container = await render(view(true));
  expect(request).toHaveBeenCalledOnce();
  await rerender(container, view(false));
  expect(container.querySelector('[data-image-state="loading"]')).not.toBeNull();
  await act(async () => finish(bytes));
  expect(container.querySelector('img')).toBeNull();
  expect(request).toHaveBeenCalledOnce();
});

it('never carries cached bytes or an open preview into a different timeline scope', async () => {
  const view = (epoch: string, loaded: boolean) => <AgentTimeline state={snapshot(epoch, loaded)} />;
  const container = await render(view('cached-first-scope', true));
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Open image: Cached diagram"]')!.click());
  await rerender(container, view('cached-other-scope', false));
  expect(container.querySelector('img')).toBeNull();
  expect(document.querySelector('dialog[aria-label="Image preview"]')).toBeNull();
});
