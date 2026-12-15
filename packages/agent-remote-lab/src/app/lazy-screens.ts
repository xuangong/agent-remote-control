// The parts of the Workbench the first screen never shows (Settings, the Trace, the Replica Inspector, the succession dialog, and the
// sheets and dialogs a person opens: the command palette, the shortcuts, the favorites' and rename dialogs, a session's use, a new or
// removed bot, a subagent's details, the session's transfer dialog with its scanner) load as chunks of their own through `lazySurface`,
// so the roster and the conversation start without their code, and a chunk that does not arrive fails only its own surface. The build
// stores these chunks with the app shell; the idle preload below warms them after the first paint, the ones opened most first, and what
// opens them loads them on intent, so opening one rarely waits.
import { useEffect, useState } from 'react';
import { lazySurface, preloadAgentCommandDetails, preloadPreviews, preloadTimelineSearch } from '@orchardworks/agent-client-web/react';
import { loadSessionSuccessionDialog } from '../conversation/LazySessionSuccessionDialog.js';
import { preloadSessionDialogs } from '../features/sessions/lazy-session-dialogs.js';
import { preloadBotSheets } from '../features/chats/lazy-bot-sheets.js';
import { preloadSubagentDetails } from '../conversation/assistant/lazy-subagent-details.js';
import { preloadSessionTransferDialog } from '../kernel/SessionLink.js';
import { applePlatform } from '../kernel/platform.js';

const settingsPage = lazySurface(() => import('../features/settings/SettingsPage.js'), module => module.SettingsPage);
const traceView = lazySurface(() => import('../features/diagnostics/TraceView.js'), module => module.TraceView);
const replicaInspector = lazySurface(() => import('../features/diagnostics/ReplicaInspector.js'), module => module.ReplicaInspector);
export const LazySettingsPage = settingsPage.Later;
export const LazyTraceView = traceView.Later;
export const LazyReplicaInspector = replicaInspector.Later;
/** Settings' code on intent: a pointer over or the focus of what opens it. */
export const preloadSettings = settingsPage.preload;

const commandPalette = lazySurface(() => import('../shell/CommandPalette.js'), module => module.CommandPalette, { frame: 'overlay' });
const shortcutsSheet = lazySurface(() => import('../shell/ShortcutsSheet.js'), module => module.ShortcutsSheet, { frame: 'overlay' });
/** The palette's code on intent: a pointer over or the focus of its button, or the modifier key of its shortcut held down. */
export const preloadCommandPalette = commandPalette.preload;

export const LazyCommandPalette = commandPalette.Later;
export const LazyShortcutsSheet = shortcutsSheet.Later;

/** Loads the code of every screen and sheet, and of the previews and search a conversation opens on demand. */
export const loadScreens = () => Promise.all([commandPalette.preload(), preloadTimelineSearch(), settingsPage.preload(), traceView.preload(), replicaInspector.preload(), loadSessionSuccessionDialog(), preloadPreviews(), preloadAgentCommandDetails(),
  shortcutsSheet.preload(), preloadSessionDialogs(), preloadBotSheets(), preloadSubagentDetails(), preloadSessionTransferDialog()]);

/**
 * What a trigger's `data-surface-intent` names: a pointer over it or its focus loads that surface's code before the click
 * (`useSurfaceIntent`). The triggers only name their surface, so every surface is loaded on intent the same way.
 */
const intents: Readonly<Record<string, () => Promise<unknown>>> = {
  palette: () => commandPalette.preload(), search: () => preloadTimelineSearch(), settings: () => settingsPage.preload(),
  share: () => preloadSessionTransferDialog(), favorites: () => preloadSessionDialogs(),
};
export type SurfaceIntent = keyof typeof intents;

/**
 * Loads a surface's code on intent: a pointer over or the focus of an element whose `data-surface-intent` names it, and for the
 * palette the modifier of its shortcut (⌘ on Apple platforms, Ctrl elsewhere) held down, so ⌘K finds the palette loaded.
 */
export function useSurfaceIntent(): void {
  useEffect(() => {
    const load = (name: string | undefined) => { if (name && name in intents) intents[name]!().catch(() => undefined); };
    const intent = (event: Event) => load((event.target as Element | null)?.closest?.('[data-surface-intent]')?.getAttribute('data-surface-intent') ?? undefined);
    const keydown = (event: KeyboardEvent) => { if (event.key === (applePlatform() ? 'Meta' : 'Control') && !event.repeat) load('palette'); };
    document.addEventListener('pointerover', intent, { passive: true });
    document.addEventListener('focusin', intent);
    window.addEventListener('keydown', keydown, { capture: true });
    return () => { document.removeEventListener('pointerover', intent); document.removeEventListener('focusin', intent); window.removeEventListener('keydown', keydown, { capture: true }); };
  }, []);
}

/** The palette and the conversation's search, the surfaces opened most, ahead of the others. */
const loadFirstScreens = () => Promise.allSettled([commandPalette.preload(), preloadTimelineSearch()]);

/**
 * Loads the screens' code once the page is idle: the palette and the search first, then the others, so on a slow network the ones opened
 * most do not share it with every other chunk. A failed load is loaded again when its surface opens or on its next intent.
 */
export function useScreenPreload(): void {
  useEffect(() => {
    const load = () => { void loadFirstScreens().then(() => loadScreens()).catch(() => undefined); };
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
