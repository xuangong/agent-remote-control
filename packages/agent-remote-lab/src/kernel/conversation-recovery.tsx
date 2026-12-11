import { conversationLocalStorage, conversationSessionStorage, storageKeys } from './conversation-storage.js';
import { cancelRecoveryWrites, flushRecoveryWrites, queueRecoveryWrite, type RecoveryWriteHandle } from './recovery-writes.js';
import { createContext } from 'react';
import { controllerPath, readControllerLocation, type ControllerLocation } from '@orchardworks/agent-remote-protocol/model';
import { clearImageDraftScope } from '@orchardworks/agent-client-web/browser';
import { deviceStore } from '@orchardworks/agent-client/device-store';
import { scopeFor } from './workspace-access.js';
import type { TimelineReadingPosition } from '@orchardworks/agent-client-web/react';

const prefix = 'agent-remote:recovery:';
const generations = new Map<string, number>();
export function recoveryGeneration(scope: string): number {
  const generation = generations.get(scope) ?? 0;
  generations.set(scope, generation);
  return generation;
}
export const RecoveryScope = createContext<ReadingPositions | undefined>(undefined);

export function readLastSession(scope: string): ControllerLocation | undefined {
  try {
    const path = conversationLocalStorage.getItem(`${prefix}${scope}:session`);
    if (!path?.startsWith('/?')) return;
    const location = readControllerLocation(new URLSearchParams(path.slice(2)));
    if (location.hostId && location.providerId && location.nativeSessionId) return location;
  } catch { /* Corrupt or unavailable storage must not prevent opening the app. */ }
}

export function saveLastSession(scope: string, location: ControllerLocation): void {
  try { conversationLocalStorage.setItem(`${prefix}${scope}:session`, controllerPath(location)); }
  catch { /* The current conversation remains usable without storage. */ }
}

export type CheckedDraftRead = { status: 'ready'; drafts: Record<string, string> } | { status: 'failed'; error: unknown };
export function readDraftsChecked(scope: string): CheckedDraftRead {
  flushRecoveryWrites(`${prefix}${scope}:drafts`);
  try {
    const value: unknown = JSON.parse(conversationSessionStorage.getItem(`${prefix}${scope}:drafts`) ?? '{}');
    if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.values(value).every(text => typeof text === 'string')) throw new Error('Saved text drafts are damaged.');
    return { status: 'ready', drafts: value as Record<string, string> };
  } catch (error) { return { status: 'failed', error }; }
}

export function readDrafts(scope: string): Record<string, string> {
  flushRecoveryWrites(`${prefix}${scope}:drafts`);
  try {
    const value: unknown = JSON.parse(conversationSessionStorage.getItem(`${prefix}${scope}:drafts`) ?? '{}');
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
  } catch { return {}; }
}

export function saveDrafts(scope: string, drafts: Record<string, string>, isCurrent: () => boolean = () => true): RecoveryWriteHandle {
  const generation = recoveryGeneration(scope);
  return queueRecoveryWrite(`${prefix}${scope}:drafts`, () => JSON.stringify(drafts), {
    isCurrent: () => isCurrent() && generation === recoveryGeneration(scope),
  });
}

export function clearConversationRecovery(scope?: string): void {
  for (const [key, generation] of generations) if (!scope || key === scope || key.startsWith(`${scope}:`)) generations.set(key, generation + 1);
  cancelRecoveryWrites(scope ? `${prefix}${scope}:` : prefix);
  // Rows this device stored of the Relay's conversations go with the sign-out, the lost lease and the principal change that call this.
  void deviceStore.purge(scope ? scopeFor(scope) : undefined).catch(() => { /* Signout still completes when browser storage is unavailable. */ });
  if (scope) void clearImageDraftScope(scope).catch(() => { /* Signout still completes when browser storage is unavailable. */ });
  try {
    for (const storage of [conversationSessionStorage, conversationLocalStorage]) {
      for (const key of storageKeys(storage)) if (key.startsWith(scope ? `${prefix}${scope}:` : prefix)) storage.removeItem(key);
    }
  } catch { /* Signing out must also work when storage is disabled. */ }
}

// The renderer owns anchors; the application only stores them for this tab and relay.
export class ReadingPositions extends Map<string, TimelineReadingPosition> {
  private readonly storageKey: string;
  constructor(readonly scope: string) {
    super();
    this.storageKey = `${prefix}${scope}:reading`;
    flushRecoveryWrites(this.storageKey);
    try {
      const entries: unknown = JSON.parse(conversationSessionStorage.getItem(this.storageKey) ?? conversationLocalStorage.getItem(this.storageKey) ?? '[]');
      if (Array.isArray(entries)) for (const entry of entries.slice(-80)) {
        if (!Array.isArray(entry) || typeof entry[0] !== 'string') continue;
        const value = entry[1];
        if (value && typeof value.following === 'boolean' && (!value.anchor ||
          (typeof value.anchor.key === 'string' && typeof value.anchor.offset === 'number' && Number.isFinite(value.anchor.offset)))) super.set(entry[0], value);
      }
    } catch { /* A fresh reading position is safe if recovery data is unavailable. */ }
  }
  override set(key: string, value: TimelineReadingPosition): this {
    const previous = this.get(key);
    if (previous?.following === value.following && previous?.latest === value.latest && JSON.stringify(previous?.anchor) === JSON.stringify(value.anchor)) return this;
    super.delete(key);
    super.set(key, value);
    if (this.size > 80) super.delete(this.keys().next().value!);
    queueRecoveryWrite(this.storageKey, () => JSON.stringify([...this]), true);
    return this;
  }
}
