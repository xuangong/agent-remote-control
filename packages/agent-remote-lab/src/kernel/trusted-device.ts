// The browser stores a non-exportable signing key per Relay account, separate from login cookies.
import { deviceMessage, isDeviceGrant, isDeviceOperation, type DeviceGrant, type DeviceUpdate, type HostProviderExecutableChange } from '@orchardworks/agent-remote-protocol';

export type TrustTarget = { hostId: string; installationId: string; name: string; connectionId?: string; persistent?: boolean; updates?: boolean };
export type TrustInventory = { label: string; namespace: string; subject: string; targets: TrustTarget[];
  grants: Array<DeviceGrant & { label?: string; current: boolean; expiresAt: number }> };
const base = '/auth/trusted-devices';
const failed = () => new Error('Could not verify the trusted device.');
const encode = (bytes: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
async function exchange(path: string, body?: unknown, signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(50000);
  return fetch(base + path, { credentials: 'same-origin', redirect: 'error', cache: 'no-store',
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    ...(body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}) });
}

export async function inventory(signal?: AbortSignal): Promise<TrustInventory> {
  const response = await exchange('', undefined, signal);
  if (!response.ok) throw failed();
  const result = await response.json() as TrustInventory;
  if (!result || typeof result.label !== 'string' || !/^[a-f0-9]{64}$/.test(result.namespace) || typeof result.subject !== 'string' ||
    !Array.isArray(result.targets) || !result.targets.every(item => item && typeof item.hostId === 'string' &&
      typeof item.name === 'string' && typeof item.installationId === 'string' && (!item.connectionId || typeof item.connectionId === 'string')) ||
    !Array.isArray(result.grants) || !result.grants.every(item => typeof item?.current === 'boolean' &&
      (item.label === undefined || typeof item.label === 'string') && Number.isSafeInteger(item.expiresAt) &&
      isDeviceGrant({ id: item.id, createdAt: item.createdAt, hostId: item.hostId, installationId: item.installationId, scope: item.scope, publicKey: item.publicKey }))) throw failed();
  return result;
}

async function browserKey(namespace: string, create: boolean) {
  const generated = create ? await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']) : undefined;
  return new Promise<CryptoKeyPair | undefined>((resolve, reject) => {
    const opening = indexedDB.open('arc-browser-trust-v1', 1);
    opening.onupgradeneeded = () => opening.result.createObjectStore('keys');
    opening.onerror = opening.onblocked = () => reject(failed());
    opening.onsuccess = () => {
      const db = opening.result;
      const tx = db.transaction('keys', 'readwrite');
      const keys = tx.objectStore('keys');
      const read = keys.get(namespace);
      read.onsuccess = () => { if (!read.result && generated) keys.add(generated, namespace); };
      tx.oncomplete = () => resolve(read.result ?? generated);
      tx.onabort = () => reject(failed());
      db.close();
    };
  });
}

export async function revokeDevice(id: string, signal: AbortSignal) {
  const response = await exchange('/revoke', { id }, signal);
  if (!response.ok || (await response.json()).ok !== true) throw failed();
}

async function perform(data: TrustInventory, target: TrustTarget, key: CryptoKeyPair,
  scope: DeviceGrant['scope'], durable: boolean, action: 'enroll' | HostProviderExecutableChange | DeviceUpdate, id?: string, signal?: AbortSignal, showCode?: (code: string) => void) {
  const publicKey = encode(await crypto.subtle.exportKey('raw', key.publicKey));
  const version = durable ? 'arc-device-v2' : 'arc-device-v1';
  const challenge = await exchange('/challenge', { scope, version, hostId: target.hostId, installationId: target.installationId, action, publicKey, id }, signal);
  if (!challenge.ok) throw failed();
  const op: unknown = await challenge.json();
  if (!isDeviceOperation(op) || op.version !== version || op.grant.scope !== scope || op.origin !== location.origin || op.namespace !== data.namespace || op.subject !== data.subject ||
    op.connectionId !== target.connectionId || op.grant.publicKey !== publicKey || op.grant.hostId !== target.hostId ||
    op.grant.installationId !== target.installationId || (id && op.grant.id !== id) || op.expiresAt <= Date.now() ||
    deviceMessage(op) !== deviceMessage({ ...op, action })) throw failed();
  showCode?.(op.nonce.slice(0, 8));
  const signature = encode(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key.privateKey, new TextEncoder().encode(deviceMessage(op))));
  return exchange('/finish', { nonce: op.nonce, signature }, signal);
}

export async function enrollDevice(data: TrustInventory, target: TrustTarget, scope: DeviceGrant['scope'], signal: AbortSignal, showCode: (code: string) => void) {
  const key = await browserKey(data.namespace, true);
  if (!key) throw failed();
  const result = await perform(data, target, key, scope, !!target.persistent, 'enroll', undefined, signal, showCode);
  if (!result.ok) throw failed();
  const { confirmation } = await result.json();
  if (signal.aborted || typeof confirmation !== 'string') throw failed();
  const saved = await exchange('/activate', { confirmation }, signal);
  if (!saved.ok || (await saved.json()).approved !== true) throw failed();
}

export async function trustedAction(baseUrl: string, hostId: string, action: HostProviderExecutableChange | DeviceUpdate) {
  const url = new URL(baseUrl);
  const namespace = /^\/u\/([a-f0-9]{64})\/?$/.exec(url.pathname)?.[1];
  if (!namespace || url.origin !== location.origin || !globalThis.indexedDB) return;
  const key = await browserKey(namespace, false).catch(() => undefined);
  if (!key) return;
  const data = await inventory();
  if (data.namespace !== namespace) throw failed();
  const scope = 'operationId' in action ? 'controller-update' : 'provider-executable';
  const grant = data.grants.find(value => value.current && value.hostId === hostId && value.scope === scope);
  if (!grant) return;
  const target = data.targets.find(item => item.hostId === hostId && item.installationId === grant.installationId);
  if (!target?.connectionId) throw failed();
  return perform(data, target, key, scope, grant.expiresAt === 0, action, grant.id);
}
