import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { errorWords, type WindowGroupRevisionsView } from '@orchardworks/agent-client';
import { useTranslate } from '@orchardworks/agent-client-web/react';
import { botViews, hasBotAppearance, isBotView, type WindowGroup } from '@orchardworks/agent-remote-protocol';
import type { BotPlace } from '../kernel/workbench-mode.js';
import { windowBindingKey, windowSuccessionLayout } from '../kernel/window-composition.js';
import type { useSessionSuccession } from './useSessionSuccession.js';
import type { GroupHandle, useWindowWorkspace } from '../features/windows/useWindowWorkspace.js';
import { useLatestHandlers } from '../kernel/keyed-callback.js';
import { useStableValue } from '../kernel/stable-value.js';

type Workspace = ReturnType<typeof useWindowWorkspace>;
type Succession = Pick<ReturnType<typeof useSessionSuccession>, 'document' | 'ensureWindowView' | 'save' | 'refresh' | 'discovering'>;
/** The Relay's group revisions as they change (the transport's `watchWindowGroups`). */
export type WatchWindowGroups = (listener: (groups: WindowGroupRevisionsView) => void) => () => void;
/** Whether the catalog the page holds is behind the Relay's: a group it lacks or holds at an older revision, or one the Relay no longer has. */
export function catalogBehind(groups: readonly WindowGroup[], relay: WindowGroupRevisionsView): boolean {
  if (!relay.loaded) return false;
  const held = new Map(groups.map(group => [group.window.id, group.window.revision]));
  for (const [id, revision] of relay.revisions) if ((held.get(id) ?? -1) < revision) return true;
  return [...held.keys()].some(id => !relay.revisions.has(id));
}
/**
 * The selected bot's group, kept live, and the catalog the roster draws, read on load and on focus and again whenever the Relay says a group
 * changed (`watchGroups`), so a bot recruited or moved while the page is open appears without a reload.
 */
export function useBotWorkspace(workspace: Workspace, succession: Succession, place: BotPlace | undefined, enabled: boolean, canRead = enabled, watchGroups?: WatchWindowGroups) {
  const t = useTranslate();
  const latest = useRef({ workspace, succession, enabled, t }); latest.current = { workspace, succession, enabled, t };
  const words = (error: unknown) => errorWords(error, latest.current.t, 'navigation.botWorkspace.failed');
  const runtime = useMemo(() => {
    const listeners = new Set<() => void>();
    const state = { active: false, version: 0, leases: new Map<string, { handle: GroupHandle; unsubscribe(): void }>(), pending: new Map<string, symbol>(), errors: new Map<string, string>(), enrolled: new Set<string>(), layouts: new Set<string>(),
      emit: () => { if (state.active) { state.version++; for (const listener of listeners) listener(); } },
      subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; }, getSnapshot: () => state.version,
    }; return state;
  }, [workspace.acquireGroup, succession.document.scope]);
  useSyncExternalStore(runtime.subscribe, runtime.getSnapshot);
  const selectedId = place?.kind === 'bot' || place?.kind === 'section' ? place.groupId : undefined;
  const deleted = selectedId ? workspace.deletedWindowIds.includes(selectedId) : false;
  // Only the selected group is kept live; the roster reads every other group from the catalog.
  const ids = enabled && selectedId && !deleted ? [selectedId] : [];
  const idsKey = JSON.stringify(ids);
  useEffect(() => {
    runtime.active = true;
    return () => {
      runtime.active = false; runtime.pending.clear();
      for (const lease of runtime.leases.values()) { lease.unsubscribe(); lease.handle.release(); } runtime.leases.clear();
    };
  }, [runtime]);
  const acquire = async (id: string): Promise<void> => {
    const token = Symbol(id); runtime.pending.set(id, token); runtime.errors.delete(id); runtime.emit();
    try {
      const handle = await latest.current.workspace.acquireGroup(id);
      if (!runtime.active || !latest.current.enabled || runtime.pending.get(id) !== token) { handle.release(); return; }
      runtime.pending.delete(id); const unsubscribe = handle.subscribe(runtime.emit); runtime.leases.set(id, { handle, unsubscribe }); runtime.emit();
    } catch (error) {
      if (!runtime.active || runtime.pending.get(id) !== token) return;
      runtime.pending.delete(id); runtime.errors.set(id, words(error)); runtime.emit();
    }
  };
  useEffect(() => {
    const wanted = new Set(ids);
    for (const [id, lease] of runtime.leases) if (!wanted.has(id)) { lease.unsubscribe(); lease.handle.release(); runtime.leases.delete(id); }
    for (const id of runtime.pending.keys()) if (!wanted.has(id)) runtime.pending.delete(id);
    for (const id of ids) {
      if (runtime.leases.has(id) || runtime.pending.has(id)) continue;
      void acquire(id);
    }
    runtime.emit();
  }, [runtime, idsKey]);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    const refreshCatalog = () => { void latest.current.workspace.refreshGroups().catch(error => {
      if (active && runtime.active && selectedId) { runtime.errors.set(selectedId, words(error)); runtime.emit(); }
    }); };
    refreshCatalog(); addEventListener('focus', refreshCatalog);
    const stopFollowing = watchGroups?.(groups => { if (catalogBehind(latest.current.workspace.groups, groups)) refreshCatalog(); });
    return () => { active = false; removeEventListener('focus', refreshCatalog); stopFollowing?.(); };
  }, [runtime, enabled, watchGroups]);
  const handle = enabled && !deleted && selectedId ? runtime.leases.get(selectedId)?.handle : undefined;
  // Until the Relay's copy is leased, or with no Relay to ask, the group the device has stored is shown read-only.
  const group = handle?.getGroup() ?? (canRead && selectedId && !deleted ? workspace.readGroup(selectedId) : undefined);
  const candidate = place?.kind === 'bot' && group && hasBotAppearance(group) ? group.window.views.find(view => view.id === place.viewId && isBotView(view) && !group.bots?.members[view.id]?.hidden) : undefined;
  const view = candidate && isBotView(candidate) ? candidate : undefined;
  // Every group Bot mode shows that holds a bot (a group with none has nothing to enroll or to ask the Relay about), the live selected one in place of its catalog copy: their bots are enrolled so a handoff
  // resolves to the current session for status, and a verified handoff is written into each group's layout.
  const enrolledGroups: WindowGroup[] = !canRead ? [] : [...new Map([...workspace.groups, ...(group ? [group] : [])]
    .filter(item => hasBotAppearance(item) && botViews(item).length > 0 && !workspace.deletedWindowIds.includes(item.window.id)).map(item => [item.window.id, item])).values()];
  const locatorSet = JSON.stringify(enrolledGroups.map(item => [item.window.id, item.window.revision, botViews(item).map(bot => [bot.id, bot.binding])]));
  useEffect(() => {
    if (!canRead || !runtime.active || !enrolledGroups.length) return;
    const current = latest.current.succession, before = current.document.editRevision;
    try {
      // Placing each bot's view needs only the groups the device holds; asking the Relay about their sessions waits for it.
      for (const item of enrolledGroups) for (const bot of botViews(item)) current.ensureWindowView(item.window.id, bot.id, bot.binding);
      if (current.document.editRevision !== before) { current.save(); runtime.emit(); }
      if (!enabled) return;
      const identities = JSON.stringify([current.document.scope, enrolledGroups.map(item => [item.window.id, botViews(item).map(bot => [bot.id, bot.binding])])]);
      if (!runtime.enrolled.has(identities)) {
        runtime.enrolled.add(identities);
        void current.refresh().catch(error => {
          if (runtime.active && latest.current.enabled && selectedId && runtime.leases.get(selectedId)?.handle === handle) { runtime.errors.set(selectedId, words(error)); runtime.emit(); }
        });
      }
    } catch (error) { if (selectedId) { runtime.errors.set(selectedId, words(error)); runtime.emit(); } }
  }, [runtime, locatorSet, canRead, enabled, succession.document]);
  useEffect(() => {
    if (!enabled || succession.discovering || !runtime.active) return;
    for (const item of enrolledGroups) {
      const current = latest.current.workspace.readGroup(item.window.id) ?? (item.window.id === group?.window.id ? group : undefined);
      if (!current || current.window.revision !== item.window.revision) continue;
      const document = latest.current.succession.document, before = document.editRevision;
      const operation = windowSuccessionLayout(document, current.window);
      if (document.editRevision !== before) { latest.current.succession.save(); runtime.emit(); }
      if (!operation) continue;
      const key = JSON.stringify([current.window.id, current.window.revision, operation]);
      if (runtime.layouts.has(key)) continue;
      runtime.layouts.add(key);
      const selected = current.window.id === selectedId;
      void latest.current.workspace.operateGroup(current.window.id, operation).catch(error => {
        // Only the selected group's failure is the selected bot's error; another group retries when it changes or is opened.
        if (selected && runtime.active && latest.current.enabled && runtime.leases.get(current.window.id)?.handle === handle) { runtime.errors.set(current.window.id, words(error)); runtime.emit(); }
      });
    }
  }, [runtime, locatorSet, succession.document, succession.document.editRevision, succession.discovering, enabled]);
  const slotId = view && group ? succession.document.windowBindings?.find(entry => entry.windowId === group.window.id && entry.viewId === view.id && entry.bindingKey === windowBindingKey(view.binding))?.slotId : undefined;
  const slot = slotId ? succession.document.slots.find(slot => slot.id === slotId) : undefined;
  // A group the device already shows needs no opening word while the Relay's copy is leased.
  const loading = enabled && !!selectedId && !deleted && runtime.pending.has(selectedId) && !group;
  const error = !enabled || !selectedId ? undefined : deleted ? t('navigation.botWorkspace.unavailable') : runtime.errors.get(selectedId) ?? (!loading && (!group || place?.kind === 'bot' && !view) ? t('navigation.botWorkspace.unavailable') : undefined);
  const actions = useLatestHandlers({
    retry: async () => {
      if (handle) { await handle.retry(); if (selectedId) runtime.errors.delete(selectedId); runtime.emit(); }
      else if (selectedId && enabled && !deleted && !runtime.pending.has(selectedId)) await acquire(selectedId);
    },
    refresh: async () => { if (!enabled) return; await latest.current.workspace.refreshGroups(); await latest.current.succession.refresh(); },
  }, [runtime]);
  const saveState = useStableValue(handle?.getSyncState());
  // One selection while the bot, its slot and its state are unchanged. The slot is edited in place, so its document's edit
  // revision counts as well as its identity.
  const editRevision = succession.document.editRevision;
  return useMemo(() => ({ group, view, slot, loading, error, saveState, ...actions }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- editRevision stands for edits of the slot made in place
    [group, view, slot, editRevision, loading, error, saveState, actions]);
}
