// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { adoptNewVersions, IDLE_BEFORE_UPDATE_MS, isQuiet, OPEN_DIALOGS, RESTART_KEY, takeRestartReason, typing, WRITES_SETTLE_MS, type NewVersionHost } from './new-version.js';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

/** A page with one composer, a dialog that can open, and a worker that can take over; on a first visit no worker controls it yet. */
function page({ firstVisit = false } = {}) {
  const listeners = new Map<string, Array<() => void>>();
  const on = (type: string, listener: () => void) => { listeners.set(type, [...listeners.get(type) ?? [], listener]); };
  const fire = (type: string) => { for (const listener of listeners.get(type) ?? []) listener(); };
  const composer = { tagName: 'TEXTAREA', value: '', textContent: '' };
  const state = { visibility: 'visible' as DocumentVisibilityState, focused: null as typeof composer | null, dialog: false, writes: 0, turn: false };
  const events: string[] = [];
  const stored = new Map<string, string>();
  const host: NewVersionHost = {
    document: {
      get visibilityState() { return state.visibility; },
      get activeElement() { return state.focused as unknown as Element | null; },
      querySelector: selectors => selectors === OPEN_DIALOGS && state.dialog ? {} as Element : null,
      addEventListener: on,
    },
    serviceWorker: { controller: firstVisit ? null : {}, addEventListener: on },
    sessionStorage: { setItem: (key, value) => { stored.set(key, value); } },
    addEventListener: on,
    setTimeout: (work, ms) => setTimeout(work, ms),
    clearTimeout: timer => clearTimeout(timer as ReturnType<typeof setTimeout>),
    reload: () => { events.push('reload'); },
  };
  const versions = adoptNewVersions(host, {
    writesInFlight: () => state.writes,
    turnRunning: () => state.turn,
    saveState: () => { events.push('save'); },
    check: () => { events.push('check'); },
    now: () => Date.now(),
  });
  const show = (visibility: DocumentVisibilityState) => { state.visibility = visibility; fire('visibilitychange'); };
  return { versions, state, events, stored, composer, show, takeOver: () => fire('controllerchange'), input: () => fire('keydown') };
}

it('reads a quiet moment: leaving needs no write in flight and no open dialog; coming back and idling also need no draft being typed', () => {
  const calm = { working: false, editing: false, writing: false, dialogOpen: false };
  for (const moment of ['left', 'returned', 'idle'] as const) {
    expect(isQuiet(moment, calm)).toBe(true);
    expect(isQuiet(moment, { ...calm, working: true })).toBe(false);
    expect(isQuiet(moment, { ...calm, writing: true })).toBe(false);
    expect(isQuiet(moment, { ...calm, dialogOpen: true })).toBe(false);
  }
  expect(isQuiet('left', { ...calm, editing: true })).toBe(true);
  expect(isQuiet('returned', { ...calm, editing: true })).toBe(false);
  expect(isQuiet('idle', { ...calm, editing: true })).toBe(false);
});

it('counts a focused text field as typing only when it holds text', () => {
  expect(typing(null)).toBe(false);
  expect(typing({ tagName: 'TEXTAREA', value: '  ', textContent: '' })).toBe(false);
  expect(typing({ tagName: 'TEXTAREA', value: 'half a thought', textContent: '' })).toBe(true);
  expect(typing({ tagName: 'INPUT', type: 'text', value: 'x', textContent: '' })).toBe(true);
  expect(typing({ tagName: 'INPUT', type: 'checkbox', value: 'on', textContent: '' })).toBe(false);
  expect(typing({ tagName: 'DIV', isContentEditable: true, textContent: 'draft' })).toBe(true);
  expect(typing({ tagName: 'BUTTON', textContent: 'Send' })).toBe(false);
});

it('never restarts before a new build has taken over, whatever the page does', () => {
  const app = page();
  app.show('hidden');
  app.show('visible');
  vi.advanceTimersByTime(IDLE_BEFORE_UPDATE_MS * 2);
  expect(app.events).toEqual([]);
});

it('restarts when the person leaves the page, after writing out its records, and marks the restart as quiet', () => {
  const app = page();
  app.takeOver();
  expect(app.events).toEqual([]);
  app.show('hidden');
  expect(app.events).toEqual(['save', 'reload']);
  expect(app.stored.get(RESTART_KEY)).toBe('quiet');
});

it('restarts at once when a new build takes over a page in the background', () => {
  const app = page();
  app.show('hidden');
  app.takeOver();
  expect(app.events).toEqual(['save', 'reload']);
});

it('restarts when the person comes back, unless they had a draft in a focused field', () => {
  const typingApp = page();
  typingApp.takeOver();
  typingApp.state.writes = 1;
  typingApp.show('hidden');
  expect(typingApp.events).toEqual([]);
  typingApp.state.writes = 0;
  typingApp.state.focused = { ...typingApp.composer, value: 'unsent' };
  typingApp.show('visible');
  expect(typingApp.events).toEqual([]);
  typingApp.state.focused = null;
  typingApp.show('hidden');
  typingApp.show('visible');
  expect(typingApp.events).toEqual(['save', 'reload']);
});

it('restarts a shown page after five minutes without input, and each input starts the wait again', () => {
  const app = page();
  app.takeOver();
  vi.advanceTimersByTime(IDLE_BEFORE_UPDATE_MS - 1_000);
  app.input();
  vi.advanceTimersByTime(IDLE_BEFORE_UPDATE_MS - 1_000);
  expect(app.events).toEqual([]);
  vi.advanceTimersByTime(1_000);
  expect(app.events).toEqual(['save', 'reload']);
});

it('waits out an open dialog or a send in flight at the idle moment, and restarts at the next idle one', () => {
  const app = page();
  app.takeOver();
  app.state.dialog = true;
  vi.advanceTimersByTime(IDLE_BEFORE_UPDATE_MS);
  expect(app.events).toEqual([]);
  app.state.dialog = false;
  app.state.writes = 2;
  vi.advanceTimersByTime(IDLE_BEFORE_UPDATE_MS);
  expect(app.events).toEqual([]);
  app.state.writes = 0;
  vi.advanceTimersByTime(IDLE_BEFORE_UPDATE_MS);
  expect(app.events).toEqual(['save', 'reload']);
});

it('never counts a moment as quiet while an agent\'s turn runs in a conversation on screen, and takes the first one after it ends', () => {
  const app = page();
  app.takeOver();
  app.state.turn = true;
  app.show('hidden');
  app.show('visible');
  vi.advanceTimersByTime(IDLE_BEFORE_UPDATE_MS * 3);
  expect(app.events).toEqual([]);
  app.state.turn = false;
  vi.advanceTimersByTime(IDLE_BEFORE_UPDATE_MS);
  expect(app.events).toEqual(['save', 'reload']);
});

it('restarts once, however many quiet moments follow', () => {
  const app = page();
  app.takeOver();
  app.show('hidden');
  app.show('visible');
  app.show('hidden');
  vi.advanceTimersByTime(IDLE_BEFORE_UPDATE_MS);
  expect(app.events).toEqual(['save', 'reload']);
});

it('a Relay this page cannot read asks for the new build at once, and the page restarts when it takes over though a draft is being typed', () => {
  const app = page();
  app.state.focused = { ...app.composer, value: 'unsent' };
  app.state.dialog = true;
  app.versions.demand();
  expect(app.events).toEqual(['check']);
  app.versions.demand();
  expect(app.events).toEqual(['check']);
  app.takeOver();
  expect(app.events).toEqual(['check', 'save', 'reload']);
  expect(app.stored.get(RESTART_KEY)).toBe('demanded');
});

it('a demanded update waits for writes in flight to be answered, at most three seconds', () => {
  const settling = page();
  settling.takeOver();
  settling.state.writes = 1;
  settling.versions.demand();
  vi.advanceTimersByTime(1_000);
  expect(settling.events).toEqual([]);
  settling.state.writes = 0;
  vi.advanceTimersByTime(250);
  expect(settling.events).toEqual(['save', 'reload']);

  const stuck = page();
  stuck.takeOver();
  stuck.state.writes = 1;
  stuck.versions.demand();
  vi.advanceTimersByTime(WRITES_SETTLE_MS - 250);
  expect(stuck.events).toEqual([]);
  vi.advanceTimersByTime(250);
  expect(stuck.events).toEqual(['save', 'reload']);
});

it('the next page reads why it started once, and a launch or an unknown mark reads as a launch', () => {
  const stored = new Map([[RESTART_KEY, 'demanded']]);
  const storage = { getItem: (key: string) => stored.get(key) ?? null, removeItem: (key: string) => { stored.delete(key); } };
  expect(takeRestartReason(storage)).toBe('demanded');
  expect(takeRestartReason(storage)).toBeUndefined();
  stored.set(RESTART_KEY, 'other');
  expect(takeRestartReason(storage)).toBeUndefined();
  expect(takeRestartReason(undefined)).toBeUndefined();
});

it('on a first visit, the worker that takes the page (to stream a video) is its own build: no restart; a later takeover is a new build', () => {
  const { events, takeOver, show } = page({ firstVisit: true });
  takeOver();
  show('hidden');
  vi.advanceTimersByTime(IDLE_BEFORE_UPDATE_MS * 2);
  expect(events).not.toContain('reload');
  show('visible');
  takeOver();
  show('hidden');
  expect(events).toEqual(['save', 'reload']);
});
