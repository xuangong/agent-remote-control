/**
 * A session's file reads answered while its runtime is not back yet (message-links L16).
 *
 * Contract. `createEarlyFileReads(options).answer(agentId, raw)` answers one page message for the session `agentId` without its
 * runtime, as the session's own wire would, and resolves to the encoded answer; it resolves to `undefined` for every message it leaves
 * to the wire: anything but a file read, a read that allows a folder, an input image, a byte request for a resource this Host has no
 * record of, and any read of a session whose conversation has no folder on this Host. A read goes through the same policy as the
 * runtime's (`local-file-reader.ts` over the conversation's folders, L12 to L14) and stores what it read in the same resource store
 * under the same identity, so the runtime, once back, serves the same resource ids.
 */
import {
  decodeClientMessage, encodeServerMessage, PROTOCOL_VERSION,
  type ResourceRangeState, type ServerMessage,
} from '@orchardworks/agent-remote-protocol';

import { localResourceIdentity } from './agent-manager.js';
import { createLocalFileResourceReader, type LocalFileResourceReader } from './resources/local-file-reader.js';
import { ResourceIngestor } from './resources/resource-ingestor.js';
import type { ResourceIdIndex } from './resources/resource-id-index.js';
import type { ResourceStore } from './resources/resource-store.js';

export interface EarlyFileReadsOptions {
  resourceStore: ResourceStore;
  resourceIdKey?: string;
  resourceIdIndex?: ResourceIdIndex;
  privateFolders?: readonly string[];
}

export interface EarlyFileReads {
  /** `roots`: the folders of the session's conversation on this Host, its own working directory among them. */
  answer(agentId: string, raw: string, roots: () => Promise<readonly string[]>): Promise<string | undefined>;
}

export function createEarlyFileReads(options: EarlyFileReadsOptions): EarlyFileReads {
  const ingestor = new ResourceIngestor({ store: options.resourceStore,
    ...(options.resourceIdKey === undefined ? {} : { resourceIdKey: options.resourceIdKey }),
    ...(options.resourceIdIndex === undefined ? {} : { resourceIdIndex: options.resourceIdIndex }) });

  async function reader(conversationRoots: () => Promise<readonly string[]>): Promise<LocalFileResourceReader | undefined> {
    const roots = await conversationRoots().catch(() => []);
    if (!roots.length) return undefined;
    return createLocalFileResourceReader({ roots: [...roots], conversationRoots,
      ...(options.privateFolders ? { privateFolders: options.privateFolders } : {}) }).catch(() => undefined);
  }

  function encoded(message: ServerMessage): string {
    const result = encodeServerMessage(message);
    if (result.status === 'rejected') throw new Error('An early file read produced an invalid answer.');
    return result.json;
  }

  return {
    async answer(agentId, raw, roots) {
      const decoded = decodeClientMessage(raw);
      if (decoded.status !== 'ok') return undefined;
      const message = decoded.value;
      if (message.type === 'resource_resolve_request') {
        const { requestId, locator, sourceLocator, allowFolder } = message.payload;
        if (message.payload.agentId !== agentId || allowFolder || locator.startsWith('input-image:')) return undefined;
        const files = await reader(roots);
        if (!files) return undefined;
        const identity = localResourceIdentity('local', locator, sourceLocator);
        const acquisition = ingestor.acquire({ agentId, locator, normalizedLocator: identity, readLocator: identity, reader: () => files.read(locator, sourceLocator) });
        if (!acquisition) return undefined;
        const binding = await acquisition.settled;
        return encoded({ protocolVersion: PROTOCOL_VERSION, type: 'resource_resolve_response',
          payload: { requestId, agentId, binding, state: ingestor.readState(agentId, binding.resourceId) } });
      }
      if (message.type === 'resource_range_request') {
        const { requestId, locator, sourceLocator, offset, length } = message.payload;
        if (message.payload.agentId !== agentId) return undefined;
        const files = await reader(roots);
        if (!files) return undefined;
        const state: ResourceRangeState = await files.readRange(locator, sourceLocator, offset, length);
        return encoded({ protocolVersion: PROTOCOL_VERSION, type: 'resource_range_response', payload: { requestId, agentId, state } });
      }
      if (message.type === 'resource_request') {
        const { requestId, resourceId } = message.payload;
        if (message.payload.agentId !== agentId) return undefined;
        const id = ingestor.canonicalId(agentId, resourceId);
        // Only what this Host already holds: a resource it must read again through the runtime waits for the runtime.
        const record = options.resourceStore.getRecord(agentId, id);
        if (!record || record.state.status === 'pending' || record.state.status === 'failed') return undefined;
        return encoded(ingestor.readResponse(requestId, agentId, resourceId));
      }
      return undefined;
    },
  };
}
