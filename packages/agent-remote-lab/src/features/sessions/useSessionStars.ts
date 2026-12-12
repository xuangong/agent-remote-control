import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { errorWords, watchList, type RemoteAgentTransport } from '@orchardworks/agent-client';
import { SessionStarsClient, FavoritesConflict, FavoritesUnreadable, type FavoriteChange, type FavoritesSnapshot, type StarInput } from './session-stars-client.js';
import { sessionKey } from '../../kernel/session-tree.js';
import { useFeedbackToast } from '../../kernel/Toast.js';
import { useTranslate } from '@orchardworks/agent-client-web/react';
import { useLatestHandlers } from '../../kernel/keyed-callback.js';
const empty = (): FavoritesSnapshot => ({ revision: 0, folders: [], stars: [] });
/** What a scope shows before its tree is confirmed; one value, so the favorites keep their identity meanwhile. */
const unconfirmed: FavoritesSnapshot = empty();
export function useSessionStars(baseUrl: string, enabled: boolean, transport?: RemoteAgentTransport) {
  const t = useTranslate();
  const service = useMemo(() => new SessionStarsClient(baseUrl), [baseUrl]);
  const [snapshot, setSnapshot] = useState<FavoritesSnapshot>(empty);
  const [confirmedScope, setConfirmedScope] = useState<string>();
  const [loading, setLoading] = useState(enabled);
  const [pending, setPending] = useState<string>();
  const [error, setError] = useState<string>();
  const latest = useRef(snapshot);
  const generation = useRef(0);
  const busy = useRef(false);
  const requestController = useRef<AbortController>();
  const lifetime = useMemo(() => ({ mounted: true }), [service, enabled, transport]);
  const activeLifetime = useRef(lifetime); activeLifetime.current = lifetime;
  const confirmedLifetime = useRef<typeof lifetime>();
  const current = () => activeLifetime.current === lifetime && lifetime.mounted;
  const publish = (value: FavoritesSnapshot) => {
    if (!current()) return;
    latest.current = value; confirmedLifetime.current = lifetime;
    setSnapshot(value); setConfirmedScope(baseUrl);
  };
  const refresh = useCallback(async () => {
    if (!current() || !enabled || busy.current) return;
    const request = ++generation.current;
    requestController.current?.abort();
    const controller = new AbortController(); requestController.current = controller;
    setLoading(true);
    try { const value = await service.snapshot(controller.signal); if (current() && generation.current === request) { publish(value); setError(undefined); } }
    catch (error) { if (current() && generation.current === request) setError(errorWords(error, t, 'sessions.stars.loadFailed')); }
    finally { if (current() && generation.current === request) setLoading(false); }
  }, [service, enabled, lifetime]);
  useEffect(() => { publish(empty()); setConfirmedScope(undefined); }, [service]);
  useEffect(() => {
    lifetime.mounted = true;
    setError(undefined); setPending(undefined); busy.current = false; setLoading(enabled);
    const unwatch = watchList(() => refresh());
    return () => { lifetime.mounted = false; ++generation.current; requestController.current?.abort(); unwatch(); };
  }, [refresh, enabled]);
  useEffect(() => {
    if (!enabled) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const remove = transport?.onSessionTitle?.(session => {
      if (!current() || confirmedLifetime.current !== lifetime) return;
      const key = sessionKey(session);
      const previous = latest.current;
      if (!previous.stars.some(star => sessionKey(star) === key && star.title !== session.title)) return;
      publish({ ...previous, stars: previous.stars.map(star => sessionKey(star) === key ? { ...star, title: session.title } : star) });
      clearTimeout(timer); timer = setTimeout(() => void refresh(), 100);
    });
    return () => { remove?.(); clearTimeout(timer); };
  }, [enabled, transport, refresh]);
  async function change(command: FavoriteChange): Promise<boolean> {
    if (!current() || confirmedLifetime.current !== lifetime || !enabled || busy.current || loading) return false;
    busy.current = true;
    const request = ++generation.current;
    requestController.current?.abort();
    const controller = new AbortController(); requestController.current = controller;
    setPending('id' in command ? command.id : command.type); setError(undefined);
    try {
      const value = await service.command({ ...command, revision: latest.current.revision }, controller.signal);
      if (!current() || request !== generation.current) return false;
      publish(value); return true;
    } catch (error) {
      if (current() && request === generation.current) {
        // A change whose answer was cut off may have been applied: read the tree again instead of sending it twice.
        setError(error instanceof FavoritesUnreadable ? t('sessions.stars.changeUnconfirmed') : errorWords(error, t, 'sessions.stars.changeUnconfirmed'));
        if (error instanceof FavoritesConflict || error instanceof FavoritesUnreadable) {
          try { const value = await service.snapshot(controller.signal); if (current() && request === generation.current) publish(value); }
          catch { /* Keep the last confirmed tree and the original failure visible. */ }
        }
      }
      return false;
    } finally { if (current() && request === generation.current) { busy.current = false; setPending(undefined); setLoading(false); } }
  }
  async function toggle(item: StarInput): Promise<void> {
    const exists = latest.current.stars.some(star => sessionKey(star) === sessionKey(item));
    const { hostId, providerId, nativeSessionId } = item;
    await change(exists ? { type: 'remove-session', session: { hostId, providerId, nativeSessionId } } : { type: 'save-session', session: item, folderId: null });
  }
  useFeedbackToast(t('sessions.favorites.title'), error);
  const handlers = useLatestHandlers({ refresh, toggle, change }, [baseUrl, service]);
  const ready = enabled && confirmedScope === baseUrl && confirmedLifetime.current === lifetime && !loading && !pending && !error;
  const shown = confirmedScope === baseUrl ? snapshot : unconfirmed;
  // One object while nothing it shows changed, so what is keyed on the favorites keeps its identity.
  return useMemo(() => ({ enabled, scope: baseUrl, ready, ...shown, loading, pending, error, ...handlers }), [enabled, baseUrl, ready, shown, loading, pending, error, handlers]);
}
export type SessionStars = ReturnType<typeof useSessionStars>;
