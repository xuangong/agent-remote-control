/**
 * Moves an open page to a newly deployed build at a quiet moment, the way an installed messaging app does (app-shell component, R7).
 * - A new build's worker takes over the open page (`controllerchange`, service-worker.ts); from then on the page is behind.
 * - It restarts on the new build when the person leaves it (the page goes to the background), when they come back to it, or when it
 *   has had no input for `IDLE_BEFORE_UPDATE_MS` while shown. No moment is quiet while an agent's turn runs in a conversation on screen,
 *   something is being written to the Relay or a dialog is open; coming back and idling also need that no draft is being typed in a
 *   focused field. A moment that is not quiet waits for the next one: a turn that ends is followed by the idle wait.
 * - A Relay this page cannot read demands the update (`demand`): it asks the browser for the new build at once and restarts as soon as
 *   one has taken over, quiet or not, once the writes in flight have settled or `WRITES_SETTLE_MS` passed.
 * - Before each restart the page's recovery records (drafts, reading places, the open conversation) are written out, and a mark in the
 *   tab's session storage tells the next page why it started, so after a demanded update it says so in one line. The restarted page
 *   restores its place from the same records every launch reads, from the stored shell; the launch screen's mark waits longer than such
 *   a start takes (index.html), so the browser keeps the page before on screen until the new one draws.
 */

export const IDLE_BEFORE_UPDATE_MS = 5 * 60_000;
/** How long a demanded update waits for writes in flight before it restarts anyway. */
export const WRITES_SETTLE_MS = 3_000;
const SETTLE_POLL_MS = 250;
/** The tab's record of why the page restarted. */
export const RESTART_KEY = 'orchard:restart';
export type RestartReason = 'quiet' | 'demanded';

/** Why this page started, read once: a restart onto a new build, or a launch (`undefined`). */
export function takeRestartReason(storage: Pick<Storage, 'getItem' | 'removeItem'> | undefined): RestartReason | undefined {
  try {
    const reason = storage?.getItem(RESTART_KEY);
    storage?.removeItem(RESTART_KEY);
    return reason === 'quiet' || reason === 'demanded' ? reason : undefined;
  } catch { return undefined; }
}

/** Elements that hold a choice the person is making; a restart would lose it. A non-modal window that is restored opts out. */
export const OPEN_DIALOGS = 'dialog[open], [role="alertdialog"], [aria-modal="true"], [role="menu"], [role="dialog"]:not([data-restored-after-update])';

export interface PageFacts {
  /** An agent's turn is running in a conversation on screen: the person is watching it arrive. */
  readonly working: boolean;
  /** A focused text field holds text the person is typing. */
  readonly editing: boolean;
  /** A write to the Relay (a send, a queued message, a saved draft) has not been answered yet. */
  readonly writing: boolean;
  readonly dialogOpen: boolean;
}
export type QuietMoment = 'left' | 'returned' | 'idle';

export function isQuiet(moment: QuietMoment, facts: PageFacts): boolean {
  if (facts.working || facts.writing || facts.dialogOpen) return false;
  return moment === 'left' || !facts.editing;
}

interface FocusedField { readonly tagName: string; readonly isContentEditable?: boolean; readonly value?: unknown; readonly textContent: string | null; readonly type?: unknown }
const TEXT_INPUTS = new Set(['', 'text', 'search', 'url', 'email', 'tel', 'password', 'number']);
/** Whether the focused element is a text field with something typed in it. */
export function typing(focused: FocusedField | null): boolean {
  if (!focused) return false;
  const tag = focused.tagName.toLowerCase();
  if (tag === 'textarea' || (tag === 'input' && TEXT_INPUTS.has(String(focused.type ?? '').toLowerCase()))) return String(focused.value ?? '').trim() !== '';
  return focused.isContentEditable === true && (focused.textContent ?? '').trim() !== '';
}

export interface NewVersionHost {
  readonly document: {
    readonly visibilityState: DocumentVisibilityState;
    readonly activeElement: Element | null;
    querySelector(selectors: string): Element | null;
    addEventListener(type: 'visibilitychange', listener: () => void): void;
  };
  readonly serviceWorker?: { readonly controller?: unknown; addEventListener(type: 'controllerchange', listener: () => void): void };
  readonly sessionStorage?: Pick<Storage, 'setItem'>;
  addEventListener(type: 'pointerdown' | 'keydown' | 'wheel' | 'touchstart', listener: () => void, options: { passive: true; capture: true }): void;
  setTimeout(work: () => void, ms: number): unknown;
  clearTimeout(timer: unknown): void;
  reload(): void;
}
export interface NewVersionPorts {
  /** Writes to the Relay not yet answered (workspace-access.ts). */
  writesInFlight(): number;
  /** Whether an agent's turn is running in a conversation on screen. */
  turnRunning(): boolean;
  /** Writes out every recovery record now, ahead of the restart. */
  saveState(): void;
  /** Asks the browser for a new build now (register.ts). */
  check(): void;
  now(): number;
}
export interface NewVersions {
  /** The Relay sent something this page cannot read: take the new build now. */
  demand(): void;
}

export function adoptNewVersions(host: NewVersionHost, ports: NewVersionPorts): NewVersions {
  let ready = false, demanded = false, restarting = false;
  let idleTimer: unknown;
  const facts = (): PageFacts => ({
    working: ports.turnRunning(),
    editing: typing(host.document.activeElement as FocusedField | null),
    writing: ports.writesInFlight() > 0,
    dialogOpen: host.document.querySelector(OPEN_DIALOGS) !== null,
  });
  const restart = (reason: RestartReason) => {
    if (restarting) return;
    restarting = true;
    host.clearTimeout(idleTimer);
    ports.saveState();
    try { host.sessionStorage?.setItem(RESTART_KEY, reason); } catch { /* The page still restarts; it shows its launch screen. */ }
    host.reload();
  };
  const restartWhenWritesSettle = () => {
    const deadline = ports.now() + WRITES_SETTLE_MS;
    const attempt = () => {
      if (ports.writesInFlight() === 0 || ports.now() >= deadline) restart('demanded');
      else host.setTimeout(attempt, SETTLE_POLL_MS);
    };
    attempt();
  };
  const tryAt = (moment: QuietMoment) => {
    if (!ready || restarting) return;
    if (isQuiet(moment, facts())) restart('quiet');
    else if (moment === 'idle') armIdle();
  };
  const armIdle = () => {
    host.clearTimeout(idleTimer);
    if (!ready || restarting || host.document.visibilityState !== 'visible') return;
    idleTimer = host.setTimeout(() => tryAt('idle'), IDLE_BEFORE_UPDATE_MS);
  };

  // A page no worker controlled is the first visit: the worker that takes it (to stream a video) is its own build, not a new one.
  let controlled = !!host.serviceWorker?.controller;
  host.serviceWorker?.addEventListener('controllerchange', () => {
    if (!controlled) { controlled = true; return; }
    ready = true;
    if (demanded) restartWhenWritesSettle();
    else if (host.document.visibilityState === 'hidden') tryAt('left');
    else armIdle();
  });
  host.document.addEventListener('visibilitychange', () => {
    if (host.document.visibilityState === 'hidden') { host.clearTimeout(idleTimer); tryAt('left'); }
    else { tryAt('returned'); armIdle(); }
  });
  for (const input of ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const) host.addEventListener(input, () => { if (ready) armIdle(); }, { passive: true, capture: true });

  return {
    demand() {
      if (demanded) return;
      demanded = true;
      if (ready) restartWhenWritesSettle();
      else ports.check();
    },
  };
}
