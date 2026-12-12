import {
  AgentOperationRejectedError,
  type AgentCapabilities, type AgentProviderAdapter, type AgentRuntimeInfo, type AgentSession, type ProviderStreamItem,
} from '@orchardworks/agent-provider-sdk';

const capabilities: AgentCapabilities = {
  history: true, sendMessage: false, steer: false, cancel: false, readResource: false, interactions: { question: false, planApproval: false, toolApproval: false },
};

/**
 * A native session read without its runtime, for the history backfill (history-backfill.md C1, C4): its stream is the newest
 * page of `readNativeTimeline` and a history boundary, and its older pages come through `readTimelineHistory`, so an agent
 * manager over it is a journal source like any resumed session. No process is started, nothing can be sent, and nothing
 * arrives live. The adapter must offer `readNativeTimeline`.
 */
export class NativeHistorySession implements AgentSession {
  readonly capabilities = capabilities;
  private disposed = false;

  constructor(private readonly adapter: Pick<AgentProviderAdapter, 'readNativeTimeline'>, readonly providerId: string, readonly nativeSessionId: string,
    private readonly pageLimit = 200) {
    if (!adapter.readNativeTimeline) throw new Error('The provider cannot read native history without its runtime.');
  }

  async *observe(): AsyncIterable<ProviderStreamItem> {
    const page = await this.adapter.readNativeTimeline!(this.nativeSessionId, { limit: this.pageLimit });
    if (this.disposed) return;
    for (const observation of page.observations) yield observation;
    yield { type: 'history_boundary', ...(page.olderCursor ? { olderCursor: page.olderCursor } : {}) };
  }

  async readTimelineHistory(cursor: string) {
    const page = await this.adapter.readNativeTimeline!(this.nativeSessionId, { cursor, limit: this.pageLimit });
    return { observations: page.observations, ...(page.olderCursor ? { nextCursor: page.olderCursor } : {}) };
  }

  async runtimeInfo(): Promise<AgentRuntimeInfo> {
    return { providerId: this.providerId, sessionId: this.nativeSessionId, status: 'idle', persistence: { providerId: this.providerId, sessionId: this.nativeSessionId, opaque: '{}' } };
  }

  async sendMessage(): Promise<void> { throw new AgentOperationRejectedError('history_only', 'A session read for its history takes no input.'); }
  async respondToInteraction(): Promise<void> { throw new AgentOperationRejectedError('history_only', 'A session read for its history has no interactions.'); }
  async dispose(): Promise<void> { this.disposed = true; }
}
