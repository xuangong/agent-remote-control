/**
 * This device's "Notify me on this device" for Settings > Assistants and for the page's own reminders: `push-device.ts` over the
 * browser's service worker, push manager and permission, and the Relay's `/v1/push-subscriptions`. It reconciles at each start and when
 * the page comes back, and tells the Relay when the device's language, its Notifications switch or its "Show previews" switch changes.
 * "Show previews" is this device's own choice, on by default, kept in the page's storage.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { HttpPushClient } from '@orchardworks/agent-client';
import type { PushLocale } from '@orchardworks/agent-remote-protocol';
import { installPlatform } from './app-install.js';
import { runsInstalled } from './installed-app.js';
import { createPushDevice, type PushDeviceView, type PushRegistration } from './push-device.js';
import { workspaceFetch } from './workspace-access.js';

export interface PushDeviceControls extends PushDeviceView {
  enable(): void; disable(): void;
  /** "Show previews": a notification starts the message under its sender; off, it names the sender only. */
  readonly previews: boolean; setPreviews(shown: boolean): void;
}

const previewsKey = 'agent-remote:push-previews';
/** This device turned push on, so a start makes a lost subscription again (`renewPush`). */
const wantedKey = 'agent-remote:push-wanted';
const wanted = {
  read: () => { try { return localStorage.getItem(wantedKey) === 'true'; } catch { return false; } },
  write: (on: boolean) => { try { if (on) localStorage.setItem(wantedKey, 'true'); else localStorage.removeItem(wantedKey); } catch { /* Turned on again by hand. */ } },
};
function storedPreviews(): boolean {
  try { return localStorage.getItem(previewsKey) !== 'false'; } catch { return true; }
}

/**
 * Push is off on a device that allows notifications and could turn it on: its reminders come only while a page of Orchard runs, which
 * Settings and the app say plainly, each with the tap that turns it on.
 */
export function pushOffWhileAllowed(push: Pick<PushDeviceView, 'availability' | 'status'>, allowed: boolean): boolean {
  return allowed && push.availability === 'available' && push.status === 'off';
}

/** How long a page waits for its service worker to be ready before it says push is unavailable here. */
const WORKER_WAIT_MS = 3_000;

/** The page's service worker registration: the one it has, or the one that becomes ready shortly after the page starts. */
async function serviceWorkerRegistration(): Promise<PushRegistration | undefined> {
  const workers = typeof navigator === 'undefined' ? undefined : navigator.serviceWorker;
  if (!workers || typeof window === 'undefined' || !('PushManager' in window)) return undefined;
  const found = await workers.getRegistration().catch(() => undefined);
  if (found) return found as unknown as PushRegistration;
  return Promise.race([workers.ready as Promise<unknown> as Promise<PushRegistration>, new Promise<undefined>(resolve => setTimeout(() => resolve(undefined), WORKER_WAIT_MS))]);
}

export function usePushDevice(baseUrl: string, active: boolean, settings: { locale: PushLocale; paused: boolean }): PushDeviceControls {
  const [previews, setPreviewsState] = useState(storedPreviews);
  const latest = useRef({ ...settings, hidePreviews: !previews });
  latest.current = { ...settings, hidePreviews: !previews };
  const setPreviews = useCallback((shown: boolean) => {
    try { localStorage.setItem(previewsKey, String(shown)); } catch { /* The choice still holds for this page. */ }
    setPreviewsState(shown);
  }, []);
  const device = useMemo(() => createPushDevice({
    facts: () => ({
      pushManager: typeof window !== 'undefined' && 'PushManager' in window,
      notifications: typeof Notification !== 'undefined',
      ios: typeof navigator !== 'undefined' && installPlatform(navigator.userAgent, navigator.maxTouchPoints ?? 0) === 'ios',
      installed: typeof window !== 'undefined' && runsInstalled(),
      permission: typeof Notification === 'undefined' ? 'denied' : Notification.permission,
    }),
    relay: new HttpPushClient(baseUrl, workspaceFetch),
    registration: serviceWorkerRegistration,
    requestPermission: () => typeof Notification === 'undefined' ? Promise.resolve('denied' as NotificationPermission) : Notification.requestPermission(),
    wanted,
  }, { locale: () => latest.current.locale, paused: () => latest.current.paused, hidePreviews: () => latest.current.hidePreviews }), [baseUrl]);
  const view = useSyncExternalStore(device.subscribe, device.view, device.view);
  useEffect(() => {
    if (!active) return;
    void device.refresh();
    const again = () => { if (document.visibilityState === 'visible') void device.refresh(); };
    document.addEventListener('visibilitychange', again);
    return () => document.removeEventListener('visibilitychange', again);
  }, [device, active]);
  useEffect(() => { if (active) void device.sync(); }, [device, active, settings.locale, settings.paused, previews]);
  return useMemo(() => ({ ...view, enable: () => { void device.enable(); }, disable: () => { void device.disable(); }, previews, setPreviews }), [view, device, previews, setPreviews]);
}
