import { act } from 'react';
import { beforeAll, afterEach, beforeEach, expect, it } from 'vitest';
import { App } from './App.js';
import { loadSuccessionIntent, saveSuccessionIntent } from './session-succession-intent.js';
import { replicaState } from './test/fixtures.js';
import { render, unmount } from './test/setup.js';
import { loadScreens } from './app/lazy-screens.js';

// The succession dialog and the previews are chunks the page warms when idle; a test opens them as a settled page would.
beforeAll(() => loadScreens());
afterEach(() => sessionStorage.clear());
beforeEach(() => { Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value() { this.open = true; } }); });
const button = (name: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === name)!;
it('lets an offline or retired primary hide and reopen its original Handoff without clearing or replacing it', async () => {
  const scope = 'http://localhost/u/handoff-owner/';
  const intent = { source: { hostId: 'original-host', agentId: 'original-agent', providerId: 'opencode', nativeSessionId: 'A', title: 'Original source' },
    operation: { operationId: 'original-op', providerId: 'opencode', nativeSessionId: 'A', expectedRevision: 4, targetProviderId: 'opencode' }, cancelRequested: true };
  saveSuccessionIntent(scope, intent);
  const props = { baseUrl: scope, initialState: replicaState, initialSessionStatus: 'disconnected' as const, actions: {} };
  const view = await render(<App {...props} />);
  expect(document.querySelector('dialog')).toBeNull();
  expect(document.querySelector('[aria-label="Handoff"]')?.textContent).toContain('Cancellation requested');
  await act(async () => button('Details').click());
  expect(document.querySelector('.lab-handoff-details')?.textContent).toContain('original-host');
  expect(button('Hand off')).toBeUndefined();
  await act(async () => button('Hide Handoff').click());
  expect(document.querySelector('.lab-handoff-details')).toBeNull();
  expect(button('Details')).toBeDefined(); expect(loadSuccessionIntent(scope)).toEqual(intent);
  await act(async () => button('Details').click());
  expect(document.querySelector('.lab-handoff-details')?.textContent).toContain('original-op');
  await unmount(view);
  await render(<App {...props} />);
  expect(document.querySelector('[aria-label="Handoff"]')).not.toBeNull();
  await act(async () => button('Details').click());
  expect(document.querySelector('.lab-handoff-details')?.textContent).toContain('Cancellation requested');
  expect(loadSuccessionIntent(scope)).toEqual(intent);
}, 5000);
