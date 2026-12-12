import { keyedError } from '@orchardworks/agent-client';
import { useCallback, useEffect, useMemo, useRef, useReducer } from 'react';
import { createWindowView, type WindowOperation, type WindowSessionBinding, type WorkspaceWindow } from '@orchardworks/agent-remote-protocol';
import { compositionSelection } from '../kernel/session-composition.js';
import { adoptWindowPrimaryRole, primaryWindowFamily, windowBindingKey, windowCompositionMapping, windowSuccessionLayout } from '../kernel/window-composition.js';
import { windowSessionBinding } from '../kernel/window-workspace.js';
import { sessionKey, type SessionEntry } from '../kernel/session-tree.js';
import type { OpenedSession } from '../kernel/directory-client.js';
import type { useSessionSuccession } from './useSessionSuccession.js';
import { useKeyedCallback } from '../kernel/keyed-callback.js';
import { useStableValue } from '../kernel/stable-value.js';

type Succession = Pick<ReturnType<typeof useSessionSuccession>, 'document' | 'desired' | 'selected' | 'discovering' | 'navigationIntent' | 'open' | 'openAttached' | 'ensureWindowView' | 'bindWindowView' | 'projectWindow' | 'leave' | 'clearPresentation'>;
interface Options {
  window?: WorkspaceWindow;
  unavailable?: boolean;
  /** A cached Window not yet confirmed by the service: its sessions are shown, but nothing is written to its layout. */
  readOnly?: boolean;
  readWindow?(): WorkspaceWindow | undefined;
  operate(operation: WindowOperation): Promise<void>;
  succession: Succession;
  enabled: boolean;
  onError(error: unknown): void;
}

/** Projects Window bindings into native Session Views without owning native execution. */
export function useWindowSessionBridge(options: Options) {
  const latest = useRef(options); latest.current = options;
  const pending = useRef(new Map<string, number>());
  const [settled, refreshProjection] = useReducer(value => value + 1, 0);
  const adopted = useRef(new Set<string>());
  const projectedGroup = useRef<string>();
  const projected = useRef<string>(), presentedGroup = useRef<string>();
  const successionAttempt = useRef<string>();
  const { window, succession, enabled } = options;
  const adoptedDocument = useRef(succession.document);
  if (adoptedDocument.current !== succession.document) {
    adoptedDocument.current = succession.document;
    adopted.current.clear();
    projected.current = undefined;
    projectedGroup.current = undefined;
    presentedGroup.current = undefined;
  }
  const groupKey = window && JSON.stringify([window.id, window.selectedPrimaryViewId]);
  const history = succession.navigationIntent.sessionIntent === 'history';
  const primary = window?.views.find(view => view.id === window.selectedPrimaryViewId);
  const concreteHistory = window ? primary?.binding?.sessionIntent === 'history' : history;
  const initialized = adopted.current.size > 0;
  if (window && groupKey && !adopted.current.has(groupKey)) {
    adoptWindowPrimaryRole(succession.document, window);
    if (enabled && (!succession.discovering || initialized)) adopted.current.add(groupKey);
  }
  // A group whose slots were already presented (a cached start before access) keeps them through the first discovery:
  // withdrawing them for its duration would remount the views' draft editors and lose their image owners.
  const slots = useStableValue(window && (!succession.discovering || initialized || adopted.current.has(groupKey!) || presentedGroup.current === groupKey) ? windowCompositionMapping(succession.document, window) : undefined);
  // Recorded after commit, so a render React discards does not count as presented.
  const presented = slots ? groupKey : undefined;
  useEffect(() => { presentedGroup.current = presented; }, [presented]);
  const primarySlot = window?.selectedPrimaryViewId ? slots?.get(window.selectedPrimaryViewId) : undefined;
  const empty = !!options.unavailable || !!window && !primary?.binding;
  useEffect(() => {
    if (!enabled || groupKey && pending.current.has(groupKey)) return;
    if (succession.discovering && (!slots || projectedGroup.current === groupKey)) return;
    if (!window && concreteHistory) return;
    succession.projectWindow(window);
    if (!window) { projected.current = undefined; projectedGroup.current = undefined; return; }
    projectedGroup.current = groupKey;
    const key = JSON.stringify([groupKey, primarySlot?.id]);
    if (!primary?.binding || !primarySlot) {
      if (projected.current !== key) { succession.clearPresentation(); projected.current = key; }
      return;
    }
    projected.current = key;
    if (history === concreteHistory && succession.desired?.slot.id === primarySlot.id && succession.selected && sessionKey(succession.selected) === sessionKey(compositionSelection(primarySlot))) return;
    let cancelled = false;
    void succession.open(compositionSelection(primarySlot), primary.binding.sessionIntent, undefined, primarySlot.id)
      .then(opened => {
        const current = latest.current.window;
        if (opened && !cancelled && current?.id === window.id && current.selectedPrimaryViewId === window.selectedPrimaryViewId) latest.current.succession.projectWindow(current);
      })
      .catch(error => { if (!cancelled) latest.current.onError(error); });
    return () => { cancelled = true; };
  }, [groupKey, window?.revision, primarySlot?.id, succession.document, enabled, concreteHistory, settled]);
  useEffect(() => {
    if (!enabled || options.readOnly || !window || succession.discovering || pending.current.size) return;
    const operation = windowSuccessionLayout(succession.document, window);
    const key = operation && JSON.stringify([window.id, window.revision, operation]);
    if (!operation || key === successionAttempt.current) return;
    successionAttempt.current = key;
    try { void options.operate(operation).catch(error => latest.current.onError(error)); }
    catch (error) { latest.current.onError(error); }
  }, [window?.id, window?.revision, succession.document.editRevision, succession.discovering, concreteHistory, enabled, options.readOnly, settled]);

  const openPrimary = useCallback(async (session: SessionEntry, attached?: OpenedSession, restoreLayout = false, keepOriginal?: boolean, slotId?: string, targetViewId?: string, sessionIntent?: 'history', expectedBinding?: WindowSessionBinding | null): Promise<boolean> => {
    const current = latest.current, targetWindow = current.readWindow ? current.readWindow() : current.window;
    if (current.unavailable) throw keyedError('windows.error.chooseAvailable');
    if (current.readOnly && targetWindow) throw keyedError('windows.error.loadToOpen');
    if (!targetWindow) return sessionIntent ? current.succession.open(session, sessionIntent, keepOriginal, slotId) : attached ? current.succession.openAttached(attached, restoreLayout) : current.succession.open(session);
    const destination = targetViewId ?? targetWindow.selectedPrimaryViewId;
    if (destination && !targetWindow.views.some(view => view.id === destination && view.placement === 'primary')) throw keyedError('windows.error.primaryUnavailable');
    const requestedBinding = windowSessionBinding(session, sessionIntent);
    const created = destination === null ? createWindowView(crypto.randomUUID(), requestedBinding, 'primary') : undefined;
    const viewId = created?.id ?? destination!, targetGroup = JSON.stringify([targetWindow.id, viewId]);
    const operation: WindowOperation = { type: 'batch', operations: [
      created ? { type: 'view.create', view: created } : { type: 'view.bind', viewId, binding: requestedBinding, ...(expectedBinding !== undefined ? { expectedBinding } : {}) },
      ...(created || targetWindow.selectedPrimaryViewId === viewId ? [{ type: 'view.select' as const, viewId }] : []),
    ] };
    if (slotId && !current.succession.document.windowBindings?.some(entry => entry.slotId === slotId && (entry.windowId !== targetWindow.id || entry.viewId !== viewId))) {
      current.succession.bindWindowView(targetWindow.id, viewId, requestedBinding, slotId);
    }
    pending.current.set(targetGroup, (pending.current.get(targetGroup) ?? 0) + 1);
    try {
      const saved = current.operate(operation);
      void saved.catch(error => {
        const active = latest.current.readWindow ? latest.current.readWindow() : latest.current.window;
        if (active?.id === targetWindow.id) latest.current.onError(error);
      });
      const next = latest.current;
      const projectedWindow = next.readWindow ? next.readWindow() : next.window;
      if (projectedWindow?.id !== targetWindow.id) return false;
      const binding = projectedWindow.views.find(view => view.id === viewId)?.binding;
      if (!binding || windowBindingKey(binding) !== windowBindingKey(requestedBinding)) return false;
      const slot = next.succession.ensureWindowView(projectedWindow.id, viewId, binding);
      adopted.current.add(targetGroup);
      if (projectedWindow.selectedPrimaryViewId !== viewId) return true;
      projectedGroup.current = targetGroup;
      next.succession.projectWindow(projectedWindow);
      const opened = await next.succession.open(session, sessionIntent, keepOriginal, slot.id, undefined, undefined, attached, restoreLayout);
      const active = latest.current.readWindow ? latest.current.readWindow() : latest.current.window;
      const activeBinding = active?.views.find(view => view.id === viewId)?.binding;
      if (active?.id !== projectedWindow.id || !activeBinding || windowBindingKey(activeBinding) !== windowBindingKey(requestedBinding)) return false;
      if (active.selectedPrimaryViewId !== viewId) return true;
      if (opened) latest.current.succession.projectWindow(active);
      return opened;
    } finally {
      const remaining = (pending.current.get(targetGroup) ?? 1) - 1;
      if (remaining) pending.current.set(targetGroup, remaining); else pending.current.delete(targetGroup);
      refreshProjection();
    }
  }, []);
  const openAttached = useCallback((session: OpenedSession, restoreLayout = false) => openPrimary(session, session, restoreLayout), [openPrimary]);
  const selected = window?.views.find(view => view.id === window.selectedViewId)?.binding;
  const family = useStableValue(window ? primaryWindowFamily(window) : undefined);
  const viewForSlot = useKeyedCallback((id: string | undefined) => id ? window?.views.find(view => slots?.get(view.id)?.id === id) : undefined, [window, slots]);
  // One bridge while the Window and its mapping are unchanged, so what is keyed on it keeps its identity.
  return useMemo(() => ({ slots, primary: primary?.binding, selected, family, empty, concreteHistory, openPrimary, openAttached, viewForSlot }),
    [slots, primary?.binding, selected, family, empty, concreteHistory, openPrimary, openAttached, viewForSlot]);
}
