/**
 * Registers the app's service worker (`/sw.js`, app-shell.ts) once the page has loaded, in a production build on a secure origin, and
 * asks for a new build while the page stays open; new-version.ts moves the open page to it at a quiet moment. The browser also checks
 * the script at every navigation, bypassing its HTTP cache. A refused registration leaves the page as it was.
 */
import { SERVICE_WORKER_PATH } from '@orchardworks/agent-relay-core/static-site';
import type { NewVersions } from './new-version.js';

export interface AppShellHost {
  readonly navigator: { readonly serviceWorker?: { register(url: string, options: RegistrationOptions): Promise<{ update(): Promise<unknown> } | void> } };
  readonly document: { readonly readyState: DocumentReadyState; readonly visibilityState: DocumentVisibilityState };
  addEventListener(type: 'load', listener: () => void, options: { once: true }): void;
  addEventListener(type: 'visibilitychange', listener: () => void): void;
  setInterval(work: () => void, ms: number): unknown;
}
export interface AppShell {
  /** Asks the browser for a new build now. */
  check(): void;
}

/** An app that comes back to the front asks for a new build, at most this often: a check is one small request for `/sw.js`. */
export const RETURN_CHECK_INTERVAL_MS = 60_000;
/** A page that stays shown (a desktop window left open) asks this often. */
export const SHOWN_CHECK_INTERVAL_MS = 10 * 60_000;

export function registerAppShell(host: AppShellHost, built: boolean, now: () => number = Date.now): AppShell | undefined {
  const workers = host.navigator.serviceWorker;
  if (!built || !workers) return;
  let registration: { update(): Promise<unknown> } | undefined;
  let checked = now();
  const check = () => {
    if (!registration) return;
    checked = now();
    registration.update().catch(() => undefined);
  };
  const register = () => {
    workers.register(SERVICE_WORKER_PATH, { scope: '/', updateViaCache: 'none' }).then(found => { registration = found || undefined; }).catch(() => undefined);
  };
  if (host.document.readyState === 'complete') register();
  else host.addEventListener('load', register, { once: true });
  host.addEventListener('visibilitychange', () => {
    if (host.document.visibilityState === 'visible' && now() - checked >= RETURN_CHECK_INTERVAL_MS) check();
  });
  host.setInterval(() => {
    if (host.document.visibilityState === 'visible' && now() - checked >= SHOWN_CHECK_INTERVAL_MS) check();
  }, SHOWN_CHECK_INTERVAL_MS);
  return { check };
}

/** What the running workbench lends the update: its writes in flight and the recovery records to write out first. */
export interface WorkbenchState { writesInFlight(): number; saveState(): void }
const noWorkbench: WorkbenchState = { writesInFlight: () => 0, saveState: () => undefined };
let workbench = noWorkbench;
let turnRunning = () => false;
/** The workbench says whether an agent's turn runs in a conversation on screen, once it knows which conversations show. */
export function lendTurnRunning(running: () => boolean): () => void {
  turnRunning = running;
  return () => { if (turnRunning === running) turnRunning = () => false; };
}
let versions: NewVersions | undefined;

/** The workbench lends its state while it runs; before it has started there is nothing to save. */
export function lendWorkbenchState(state: WorkbenchState): () => void {
  workbench = state;
  return () => { if (workbench === state) workbench = noWorkbench; };
}
/** The Relay sent something this page cannot read: take the new build now (new-version.ts). */
export function demandNewVersion(): void { if (versions) versions.demand(); else demandedEarly = true; }
let demandedEarly = false;

/** Moves this browser page to each new build at a quiet moment; the rules load after the page has started (new-version.ts). */
export async function followNewVersions(page: Window, shell: AppShell): Promise<void> {
  const { adoptNewVersions } = await import('./new-version.js');
  versions = adoptNewVersions({
    document: page.document,
    ...(page.navigator.serviceWorker ? { serviceWorker: page.navigator.serviceWorker } : {}),
    ...(sessionStorageOf(page) ? { sessionStorage: sessionStorageOf(page)! } : {}),
    addEventListener: (type, listener, options) => page.addEventListener(type, listener, options),
    setTimeout: (work, ms) => page.setTimeout(work, ms),
    clearTimeout: timer => page.clearTimeout(timer as number | undefined),
    reload: () => page.location.reload(),
  }, {
    writesInFlight: () => workbench.writesInFlight(),
    turnRunning: () => { try { return turnRunning(); } catch { return false; } },
    saveState: () => { try { workbench.saveState(); } catch { /* The records already written still restore the page. */ } },
    check: shell.check,
    now: Date.now,
  });
  if (demandedEarly) versions.demand();
}

function sessionStorageOf(page: Window): Storage | undefined {
  try { return page.sessionStorage; } catch { return undefined; }
}
