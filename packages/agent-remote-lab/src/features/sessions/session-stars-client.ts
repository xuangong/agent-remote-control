import { workspaceFetch } from '../../kernel/workspace-access.js';
import { validSessionStar, type SessionStar, type StarIdentity, type VisibleSessionStar } from '@orchardworks/agent-remote-protocol/model';
export type { SessionStar, StarIdentity, VisibleSessionStar };
export type StarInput = Omit<SessionStar, 'starredAt'>;
function validSuccessionProgress(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const progress = value as Record<string, unknown>;
  if (progress.version !== 1 || Object.keys(progress).some(key => !['version', 'roles'].includes(key)) || !Array.isArray(progress.roles) || progress.roles.length > 1024) return false;
  const scopes = new Set<string>();
  return progress.roles.every((item: unknown) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
    const role = item as Record<string, unknown>;
    const fields = ['hostId', 'controllerId', 'roleId', 'roleRevision', 'operationId', 'status'];
    if (Object.keys(role).length !== fields.length || Object.keys(role).some(key => !fields.includes(key)) ||
      !['hostId', 'controllerId', 'roleId', 'operationId'].every(key => typeof role[key] === 'string' && (role[key] as string).length > 0 && (role[key] as string).length <= 512 && !/[\u0000-\u001f\u007f]/.test(role[key] as string)) ||
      !/^[A-Za-z0-9_-]{1,256}$/.test(role.hostId as string) || !Number.isSafeInteger(role.roleRevision) || (role.roleRevision as number) < 2 || !['pending', 'applied'].includes(role.status as string)) return false;
    const key = JSON.stringify([role.hostId, role.controllerId, role.roleId]);
    if (scopes.has(key)) return false;
    scopes.add(key); return true;
  });
}
/** The first field of a favorites answer that breaks the contract, or undefined when the answer keeps it. */
function starViolation(star: any, index: number, organized: boolean): string | undefined {
  const at = `stars[${index}]`;
  if (!star || typeof star !== 'object' || Array.isArray(star)) return at;
  if (!validSessionStar(star as unknown)) {
    for (const key of ['hostId', 'providerId', 'nativeSessionId', 'title', 'starredAt', 'parentNativeSessionId', 'workspace'] as const)
      if (!validSessionStar({ hostId: 'h', providerId: 'p', nativeSessionId: 'n', title: 't', starredAt: 0, [key]: star[key] })) return `${at}.${key}`;
    return at;
  }
  if (typeof star.available !== 'boolean') return `${at}.available`;
  if (typeof star.online !== 'boolean') return `${at}.online`;
  if (!organized) return undefined;
  if (typeof star.favoriteId !== 'string') return `${at}.favoriteId`;
  if (star.folderId !== null && typeof star.folderId !== 'string') return `${at}.folderId`;
  if (!Number.isSafeInteger(star.order)) return `${at}.order`;
  return undefined;
}
function folderViolation(folder: any, index: number): string | undefined {
  const at = `folders[${index}]`;
  if (!folder || typeof folder !== 'object') return at;
  if (typeof folder.id !== 'string') return `${at}.id`;
  if (typeof folder.title !== 'string') return `${at}.title`;
  if (folder.parentId !== null && typeof folder.parentId !== 'string') return `${at}.parentId`;
  if (!Number.isSafeInteger(folder.order)) return `${at}.order`;
  return undefined;
}
const firstOf = (items: unknown[], check: (item: any, index: number) => string | undefined) => {
  for (const [index, item] of items.entries()) { const field = check(item, index); if (field) return field; }
  return undefined;
};
function starsViolation(value: any): string | undefined {
  return Array.isArray(value?.stars) ? firstOf(value.stars, (star, index) => starViolation(star, index, false)) : 'stars';
}
function favoritesViolation(value: any): string | undefined {
  if (value?.successionProgress !== undefined && !validSuccessionProgress(value.successionProgress)) return 'successionProgress';
  if (!Number.isSafeInteger(value?.revision) || value.revision < 0) return 'revision';
  if (!Array.isArray(value.folders)) return 'folders';
  if (!Array.isArray(value.stars)) return 'stars';
  return firstOf(value.folders, folderViolation) ?? firstOf(value.stars, (star, index) => starViolation(star, index, true));
}
/** A parsed answer that breaks the contract names its field, in the message and in the console, so the next case says which. */
function invalidAnswer(path: string, field: string): Error {
  console.warn(`Favorites: the answer of ${path} breaks the contract at ${field}.`);
  return withMessageKey(new Error(`The favorites response is invalid (${field}).`), 'client.view.favoritesInvalid', { field });
}
/** A successful answer whose body could not be read to the end or is not JSON: a load failure, never an invalid answer. */
export class FavoritesUnreadable extends Error {
  constructor() { super('Favorites could not be loaded. Try again.'); withMessageKey(this, 'client.view.favoritesUnreadable'); }
}
const unread = Symbol('unread');
export class SessionStarsClient {
  constructor(private readonly baseUrl: string, private readonly fetcher: typeof fetch = workspaceFetch) {}
  /**
   * Sends one request and reads its JSON body. A read of a successful answer that is cut off (a network drop, a suspended
   * page, the timeout) or that is not JSON (a proxy page) is asked again once when the request only reads.
   */
  private async exchange(path: string, method: string, body: unknown, signal: AbortSignal | undefined): Promise<{ response: Response; value: any }> {
    for (let attempt = 0; ; attempt++) {
      const response = await this.fetcher(new URL(path, this.baseUrl), { method, credentials: 'same-origin', cache: 'no-store',
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(12000)]) : AbortSignal.timeout(12000),
        ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}) });
      const value = await response.json().catch(() => unread);
      signal?.throwIfAborted();
      if (value !== unread || !response.ok) return { response, value: value === unread ? undefined : value };
      if (method !== 'GET' || attempt > 0) throw new FavoritesUnreadable();
    }
  }
  private async request(method: string, body?: StarInput | StarIdentity, signal?: AbortSignal): Promise<VisibleSessionStar[]> {
    const { response, value } = await this.exchange('v1/stars', method, body, signal);
    if (!response.ok) throw typeof value?.error === 'string' ? new Error(value.error) : withMessageKey(new Error('Favorites could not be updated. Try again.'), 'client.view.favoritesFailed');
    const field = starsViolation(value);
    if (field) throw invalidAnswer('v1/stars', field);
    return value.stars;
  }
  private async favoritesRequest(command?: FavoriteCommand, signal?: AbortSignal): Promise<FavoritesSnapshot> {
    const { response, value } = await this.exchange('v1/favorites', command ? 'POST' : 'GET', command, signal);
    if (!response.ok) {
      const message = typeof value?.error === 'string' ? value.error : 'Favorites could not be updated. Try again.';
      if (response.status === 409) throw new FavoritesConflict(message);
      throw typeof value?.error === 'string' ? new Error(message) : withMessageKey(new Error(message), 'client.view.favoritesFailed');
    }
    const field = favoritesViolation(value);
    if (field) throw invalidAnswer('v1/favorites', field);
    return value;
  }
  snapshot(signal?: AbortSignal) { return this.favoritesRequest(undefined, signal); }
  command(command: FavoriteCommand, signal?: AbortSignal) { return this.favoritesRequest(command, signal); }
  list(signal?: AbortSignal) { return this.request('GET', undefined, signal); }
  save(item: StarInput, signal?: AbortSignal) { return this.request('POST', item, signal); }
  remove(item: StarIdentity, signal?: AbortSignal) { return this.request('DELETE', { hostId: item.hostId, providerId: item.providerId, nativeSessionId: item.nativeSessionId }, signal); }
}

export type { Folder, FavoritesSnapshot, FavoriteCommand } from '@orchardworks/agent-remote-protocol/model';
import type { FavoritesSnapshot, FavoriteCommand } from '@orchardworks/agent-remote-protocol/model';
import { withMessageKey } from '@orchardworks/agent-client';
type WithoutRevision<T> = T extends unknown ? Omit<T, 'revision'> : never;
export type FavoriteChange = WithoutRevision<FavoriteCommand>;
export class FavoritesConflict extends Error {}
