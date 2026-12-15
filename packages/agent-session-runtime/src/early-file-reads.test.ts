import { mkdir, mkdtemp, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { PROTOCOL_VERSION } from '@orchardworks/agent-remote-protocol';
import { afterEach, describe, expect, it } from 'vitest';

import { localResourceIdentity } from './agent-manager.js';
import { createEarlyFileReads } from './early-file-reads.js';
import { ResourceIngestor } from './resources/resource-ingestor.js';
import { InMemoryResourceStore } from './resources/resource-store.js';

const KEY = 'early-read-key';
const folders: string[] = [];
afterEach(async () => { await Promise.all(folders.splice(0).map(folder => rm(folder, { recursive: true, force: true }))); });

async function conversation(): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'early-file-reads-')));
  folders.push(root);
  await mkdir(join(root, 'neck'));
  await writeFile(join(root, 'neck', 'index.html'), '<!doctype html><h1>Neck</h1>');
  // An MP4's first box (`ftyp`), which is what the reader knows a video by, and some bytes after it.
  await writeFile(join(root, 'neck', 'film.mp4'), Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.from([0, 0, 2, 0]), Buffer.from('isommp41'), Buffer.alloc(40)]));
  return root;
}
const ask = (type: string, payload: Record<string, unknown>) => JSON.stringify({ protocolVersion: PROTOCOL_VERSION, type, payload: { agentId: 'agent-1', ...payload } });

describe('file reads beside the runtime (message-links L16)', () => {
  it('resolves, reads and ranges a file of the conversation without its runtime, under the ids its runtime will use', async () => {
    const root = await conversation(), store = new InMemoryResourceStore();
    const reads = createEarlyFileReads({ resourceStore: store, resourceIdKey: KEY });
    const roots = async () => [root];
    const locator = join(root, 'neck', 'index.html');
    const resolved = JSON.parse((await reads.answer('agent-1', ask('resource_resolve_request', { requestId: 'r1', locator }), roots))!);
    expect(resolved).toMatchObject({ type: 'resource_resolve_response', payload: { requestId: 'r1', agentId: 'agent-1', binding: { locator, status: 'available' },
      state: { status: 'available', mediaType: 'text/html', byteLength: 28 } } });
    const bytes = JSON.parse((await reads.answer('agent-1', ask('resource_request', { requestId: 'r2', resourceId: resolved.payload.binding.resourceId }), roots))!);
    expect(Buffer.from(bytes.payload.state.contentBase64, 'base64').toString()).toBe('<!doctype html><h1>Neck</h1>');
    // The runtime, once back, reads the same id from the same store.
    const runtime = new ResourceIngestor({ store, resourceIdKey: KEY });
    const identity = localResourceIdentity('local', locator);
    const again = await runtime.acquire({ agentId: 'agent-1', locator, normalizedLocator: identity, readLocator: identity,
      reader: async () => ({ status: 'available', mediaType: 'text/html', bytes: new TextEncoder().encode('<!doctype html><h1>Neck</h1>') }) })!.settled;
    expect(again.resourceId).toBe(resolved.payload.binding.resourceId);
    const part = JSON.parse((await reads.answer('agent-1', ask('resource_range_request', { requestId: 'r3', locator: join(root, 'neck', 'film.mp4'), offset: 0, length: 16 }), roots))!);
    expect(part).toMatchObject({ type: 'resource_range_response', payload: { requestId: 'r3', state: { status: 'available', offset: 0, byteLength: (await stat(join(root, 'neck', 'film.mp4'))).size } } });
  });

  it('refuses a file outside the conversation as the runtime would', async () => {
    const root = await conversation();
    const reads = createEarlyFileReads({ resourceStore: new InMemoryResourceStore() });
    const answer = JSON.parse((await reads.answer('agent-1', ask('resource_resolve_request', { requestId: 'r1', locator: '/etc/hosts' }), async () => [root]))!);
    expect(answer.payload.binding.status).toBe('unavailable');
    expect(answer.payload.state).toMatchObject({ status: 'unavailable', code: 'outside_conversation' });
  });

  it("leaves to the session's wire what needs it: allowing a folder, an input image, bytes it never read, a session with no folder, any other message", async () => {
    const root = await conversation();
    const reads = createEarlyFileReads({ resourceStore: new InMemoryResourceStore() });
    const roots = async () => [root];
    for (const raw of [
      ask('resource_resolve_request', { requestId: 'r1', locator: join(root, 'neck', 'index.html'), allowFolder: true }),
      ask('resource_resolve_request', { requestId: 'r2', locator: 'input-image:00000000-0000-4000-8000-000000000000' }),
      ask('resource_request', { requestId: 'r3', resourceId: 'rid_unknown' }),
      ask('resource_resolve_request', { requestId: 'r4', agentId: 'agent-2', locator: join(root, 'neck', 'index.html') }),
      ask('timeline_request', { requestId: 'r5', direction: 'tail', limit: 10 }),
    ]) expect(await reads.answer('agent-1', raw, roots)).toBeUndefined();
    expect(await reads.answer('agent-1', ask('resource_resolve_request', { requestId: 'r6', locator: join(root, 'neck', 'index.html') }), async () => [])).toBeUndefined();
  });
});
