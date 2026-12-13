import { previousWorkspacePath } from './kernel/workspace-access.js';
import { keepInstalledAppStorage } from './kernel/installed-app.js';
import { startDeviceStore } from './device-store-start.js';
import { loadChunkWithRecovery } from './chunk-recovery.js';

// The entry imports this module before any other, so the request for the `App` chunk, the largest of the page, leaves before React and
// the entry's own modules are evaluated, and the browser compiles the chunk meanwhile.

// The installed app asks to keep its storage before it reads any, so a week away does not cost it its conversations or pending messages.
void keepInstalledAppStorage();
export const gatewayMode = document.querySelector('meta[name="agent-remote-auth"]')?.getAttribute('content') === 'gateway';
// The application chunk waits at most a second for the stored conversations, so its first render already reads them.
const storedConversations = Promise.race([startDeviceStore(gatewayMode), new Promise<void>(resolve => setTimeout(resolve, 1000))]);
export const loadApp = () => loadChunkWithRecovery(() => Promise.all([import('./App.js'), storedConversations]).then(([module]) => ({ default: module.App })));
/** A person who used a workspace on this device is likely to again: the chunk loads at once, before anything renders. */
export const appModule = previousWorkspacePath() ? loadApp() : undefined;
// The page's first date formatter loads its language's calendar data, a few milliseconds the timeline's first rows (each with its
// local time) would wait for. The main thread is idle while the chunk above compiles, so the data loads then.
if (appModule) setTimeout(() => { new Intl.DateTimeFormat(undefined, { dateStyle: 'short' }).format(0); new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(0); }, 0);
