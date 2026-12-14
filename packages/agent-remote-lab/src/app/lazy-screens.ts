// The parts of the Workbench the first screen never shows (Settings, the Trace, the Replica Inspector, the succession dialog, and the
// sheets and dialogs a person opens: the command palette, the shortcuts, the favorites' and rename dialogs, a session's use, a new or
// removed bot, a subagent's details, the session's transfer dialog with its scanner) load as chunks of their own, so the roster and the conversation start without their code. The build
// stores these chunks with the app shell, and the idle preload below warms them after the first paint, so opening one costs no network.
import { lazy, useEffect, useState } from 'react';
import { lazySurface, preloadAgentCommandDetails, preloadPreviews, preloadTimelineSearch } from '@orchardworks/agent-client-web/react';
import { loadSessionSuccessionDialog } from '../conversation/LazySessionSuccessionDialog.js';
import type { CommandPalette } from '../shell/CommandPalette.js';
import type { ShortcutsSheet } from '../shell/ShortcutsSheet.js';
import { preloadSessionDialogs } from '../features/sessions/lazy-session-dialogs.js';
import { preloadBotSheets } from '../features/chats/lazy-bot-sheets.js';
import { preloadSubagentDetails } from '../conversation/assistant/lazy-subagent-details.js';
import { preloadSessionTransferDialog } from '../kernel/SessionLink.js';

const loadSettings = () => import('../features/settings/SettingsPage.js');
const loadTrace = () => import('../features/diagnostics/TraceView.js');
const loadInspector = () => import('../features/diagnostics/ReplicaInspector.js');

export const LazySettingsPage = lazy(() => loadSettings().then(module => ({ default: module.SettingsPage })));
export const LazyTraceView = lazy(() => loadTrace().then(module => ({ default: module.TraceView })));
export const LazyReplicaInspector = lazy(() => loadInspector().then(module => ({ default: module.ReplicaInspector })));

const commandPalette = lazySurface<typeof CommandPalette>(() => import('../shell/CommandPalette.js').then(module => module.CommandPalette));
const shortcutsSheet = lazySurface<typeof ShortcutsSheet>(() => import('../shell/ShortcutsSheet.js').then(module => module.ShortcutsSheet));

export const LazyCommandPalette = commandPalette.Later;
export const LazyShortcutsSheet = shortcutsSheet.Later;

/** Loads the code of every screen and sheet, and of the previews and search a conversation opens on demand. */
export const loadScreens = () => Promise.all([loadSettings(), loadTrace(), loadInspector(), loadSessionSuccessionDialog(), preloadPreviews(), preloadTimelineSearch(), preloadAgentCommandDetails(),
  commandPalette.preload(), shortcutsSheet.preload(), preloadSessionDialogs(), preloadBotSheets(), preloadSubagentDetails(), preloadSessionTransferDialog()]);

/** Loads the screens' code once the page is idle; a failed load is retried when the screen opens. */
export function useScreenPreload(): void {
  useEffect(() => {
    const load = () => { loadScreens().catch(() => undefined); };
    const idle = (window as { requestIdleCallback?: (callback: () => void, options: { timeout: number }) => number }).requestIdleCallback;
    if (idle) { idle(load, { timeout: 3000 }); return undefined; }
    const timer = setTimeout(load, 1500);
    return () => clearTimeout(timer);
  }, []);
}

/** True from the first time `shown` is true on: a screen mounts when first opened and then stays, as it did when it was always mounted. */
export function useEverShown(shown: boolean): boolean {
  const [ever, setEver] = useState(shown);
  useEffect(() => { if (shown) setEver(true); }, [shown]);
  return ever || shown;
}
