/**
 * The service worker's script, built on its own into `/sw.js` by app-shell-plugin.ts with the build's shell (`__APP_SHELL__`). It only
 * wires the worker's events: the app shell's to app-shell.ts, and push reminders and their clicks to push-events.ts (I5c). The page's
 * types know no worker scope, so the few events it handles are typed here.
 */
import { appShellWorker, DIRECT_ROUTES, type AppShell } from './app-shell.js';
import { installPushEvents, type PushWorkerScope } from './push-events.js';
import { answerMediaStreamPing, respondToMediaStream, type MediaStreamFetch, type MediaStreamMessage, type MediaStreamWorkerScope } from '@orchardworks/agent-client-web/media-stream-worker';

declare const __APP_SHELL__: AppShell;

interface ExtendableEvent extends Event { waitUntil(work: Promise<unknown>): void }
/** Chromium's static routing: requests a route sends to the network never wake the worker. */
interface InstallEvent extends ExtendableEvent { addRoutes?(routes: readonly unknown[]): Promise<void> }
declare const URLPattern: (new (input: { pathname: string; baseURL?: string }) => unknown) | undefined;
interface FetchEvent extends ExtendableEvent, MediaStreamFetch {
  readonly request: Request;
  respondWith(response: Promise<Response>): void;
}
interface WorkerScope {
  readonly location: { readonly origin: string };
  skipWaiting(): Promise<void>;
  addEventListener(type: 'install', listener: (event: InstallEvent) => void): void;
  addEventListener(type: 'activate', listener: (event: ExtendableEvent) => void): void;
  addEventListener(type: 'fetch', listener: (event: FetchEvent) => void): void;
  addEventListener(type: 'message', listener: (event: MediaStreamMessage & ExtendableEvent) => void): void;
}
/** Taking the pages of this origin that no worker controls yet. */
interface ClaimingScope { readonly clients: { claim(): Promise<void> } }

const scope = self as unknown as WorkerScope & PushWorkerScope & MediaStreamWorkerScope;
const claiming = self as unknown as ClaimingScope;
const worker = appShellWorker<Request>(__APP_SHELL__, { caches, fetch: request => fetch(request) });

/** The direct routes in the browser's terms, where it has them; a refusal leaves every request to the fetch event. */
function directRoutes(event: InstallEvent): Promise<void> {
  if (!event.addRoutes || typeof URLPattern !== 'function') return Promise.resolve();
  return event.addRoutes(DIRECT_ROUTES.map(route => 'navigations' in route
    ? { condition: { requestMode: 'navigate' }, source: route.source }
    : { condition: { urlPattern: new URLPattern({ pathname: route.pathname, ...(route.ownOrigin ? { baseURL: scope.location.origin } : {}) }) }, source: route.source }))
    .catch(() => undefined);
}

// A new build takes over as soon as its shell is stored. The next page opens from it; pages already open keep their own build's bundles
// until they restart onto it at a quiet moment (new-version.ts, told by `controllerchange`).
scope.addEventListener('install', event => event.waitUntil(Promise.all([directRoutes(event), worker.install()]).then(() => scope.skipWaiting())));
scope.addEventListener('activate', event => event.waitUntil(worker.activate()));
scope.addEventListener('fetch', event => {
  // A Host audio or video file a page streams: the player's Range requests are answered with parts the page reads from the Host.
  if (respondToMediaStream(scope, event)) return;
  const answer = worker.respond(event.request, { origin: scope.location.origin, waitUntil: work => event.waitUntil(work) });
  if (answer) event.respondWith(answer);
});
// A first-visit page that wants to stream a Host video asks the worker to take it; until then nothing of that page goes through it.
scope.addEventListener('message', event => {
  const answered = answerMediaStreamPing(event, () => claiming.clients.claim());
  if (answered instanceof Promise) event.waitUntil(answered);
});
// A push shows its reminder and sets the badge's number; a click focuses the page that shows the conversation, or opens it.
installPushEvents(scope);
