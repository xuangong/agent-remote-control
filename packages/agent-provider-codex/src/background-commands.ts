/** One thread's unified exec terminals. A listed terminal can still be a foreground call. */
import type { AgentBackgroundTask } from '@orchardworks/agent-provider-sdk';
import { CodexAppServerRpcError, type CodexAppServerTransport } from './app-server-transport.js';
import { isRecord, readItem, readString, readTurnId } from './native.js';

/** Raw call returns are opt-in on new threads. Retry only a definitive parameter rejection. */
export async function openCodexThread(transport: Pick<CodexAppServerTransport, 'request'>, method: 'thread/start' | 'thread/fork', params: Record<string, unknown>) {
  if (method === 'thread/fork') return transport.request(method, params);
  try { return await transport.request(method, { ...params, experimentalRawEvents: true }); }
  catch (error) {
    if (!(error instanceof CodexAppServerRpcError && error.message.includes('experimentalRawEvents')
      && (error.code === -32602 || error.code === -32600 && /unknown field|requires experimentalApi capability/.test(error.message)))) throw error;
    return transport.request(method, params);
  }
}

// Some app-servers reject an unknown method while decoding the request enum, before JSON-RPC dispatch.
function unsupportedList(error: unknown): boolean {
  return isRecord(error) && (error.code === -32601 || error.code === -32600 && typeof error.message === 'string'
    && (error.message.startsWith('Invalid request: unknown variant `thread/backgroundTerminals/list`')
      || error.message.startsWith('thread/backgroundTerminals/list requires experimentalApi capability')));
}

type Start = { processId: string; turnId: string | undefined; yielded?: boolean; startedAt: string };
const timestamp = (value: unknown, now: () => number) =>
  new Date(typeof value === 'number' && value > 0 && value <= 8.64e15 ? value : now()).toISOString();
const key = (itemId: string, processId: string) => JSON.stringify([itemId, processId]);

export class BackgroundCommands {
  private readonly starts = new Map<string, Start>();
  private readonly running = new Map<string, AgentBackgroundTask>();
  private readonly ended: AgentBackgroundTask[] = [];
  private revision = 0;
  private finished: Set<string> | undefined;
  private unsupported = false;
  private discoverOnIdle = false;

  constructor(
    private readonly list: (cursor?: string, limit?: number) => Promise<unknown>,
    private readonly changed: () => void,
    private readonly now: () => number,
  ) {}

  get count(): number { return this.running.size; }
  get busy(): boolean { return this.running.size > 0 || !!this.finished; }
  tasks(): AgentBackgroundTask[] {
    return [...this.running.values(), ...this.ended].slice(0, 50).map(task => ({ ...task }));
  }

  /** The optional check before a shared resume uses the same capability as the subsequent snapshot. */
  async hasLoadedTerminals(): Promise<boolean> {
    if (this.unsupported) return false;
    try {
      const page = await this.list(undefined, 1);
      return isRecord(page) && Array.isArray(page.data) && page.data.length > 0;
    } catch (error) {
      if (unsupportedList(error)) this.unsupported = true;
      return false;
    }
  }

  invalidate(): void {
    this.revision++;
    this.finished = undefined;
    this.unsupported = false;
    this.starts.clear();
  }

  /** A snapshot can prove an exit missed while disconnected, but never announces historical commands as new results. */
  restore(items: Iterable<unknown>, idle: boolean): Promise<void> {
    if (this.unsupported) return Promise.resolve();
    this.invalidate();
    for (const item of items) if (isRecord(item)) this.complete(item);
    this.discoverOnIdle = !idle;
    return this.refresh(idle, true);
  }

  observe(method: string, params: unknown): Promise<void> | undefined {
    if (this.unsupported) return;
    if (method === 'turn/completed' || method === 'thread/status/changed' && isRecord(params) && isRecord(params.status) && params.status.type === 'idle') {
      if (!this.discoverOnIdle && !this.starts.size) return;
      const pending = new Map(this.starts);
      if (!this.discoverOnIdle && [...pending].every(([id, start]) => this.running.has(key(id, start.processId)))) {
        this.starts.clear();
        return;
      }
      this.discoverOnIdle = false;
      return this.refresh(true).finally(() => {
        for (const [id, start] of pending) if (this.starts.get(id) === start) this.starts.delete(id);
      });
    }
    const item = readItem(params);
    if (!item) return;
    if (method === 'rawResponseItem/completed' && item.type === 'function_call_output') {
      // Only the return of the original call proves it yielded. Never parse or retain its output.
      const id = readString(item.call_id);
      const start = id && this.starts.get(id);
      if (start && start.turnId && start.turnId === readTurnId(params)) {
        start.yielded = true;
        void this.refresh(false);
      }
      return;
    }
    if (item.type !== 'commandExecution' || item.source !== 'unifiedExecStartup') return;
    const id = readString(item.id), processId = readString(item.processId);
    if (!id || !processId) return;
    if (method === 'item/started') {
      this.starts.set(id, { processId, turnId: readTurnId(params), startedAt: timestamp(item.startedAtMs, this.now) });
    } else if (method === 'item/completed') {
      this.complete(item);
    }
  }

  private complete(item: Record<string, unknown>): void {
    if (item.type !== 'commandExecution' || item.source !== 'unifiedExecStartup') return;
    const id = readString(item.id), processId = readString(item.processId);
    if (!id || !processId || item.status === 'inProgress') return;
    const identity = key(id, processId);
    if (this.starts.get(id)?.processId === processId) this.starts.delete(id);
    this.finished?.add(identity);
    const task = this.running.get(identity);
    if (!task) return;
    this.running.delete(identity);
    const status = item.exitCode === -1 ? 'stopped' : item.status === 'failed' ? 'failed'
      : item.status === 'completed' && item.exitCode === 0 ? 'completed' : undefined;
    if (status) {
      this.ended.unshift({ ...task, status, endedAt: timestamp(item.completedAtMs, this.now) });
      this.ended.splice(50);
    }
    this.changed();
  }

  private async refresh(idle: boolean, restoring = false): Promise<void> {
    const revision = ++this.revision;
    const finished = this.finished = new Set<string>();
    const found = new Map<string, AgentBackgroundTask>();
    const cursors = new Set<string>();
    let cursor: string | undefined;
    try {
      do {
        const page = await this.list(cursor);
        if (revision !== this.revision) return;
        if (!isRecord(page) || !Array.isArray(page.data)) throw new Error('Invalid terminal list');
        for (const row of page.data) {
          if (!isRecord(row)) continue;
          const id = readString(row.itemId), processId = readString(row.processId);
          if (!id || !processId || typeof row.command !== 'string') continue;
          const identity = key(id, processId);
          const previous = this.running.get(identity);
          const start = this.starts.get(id);
          if (!idle && !previous && !(start?.yielded && start.processId === processId)) continue;
          found.set(identity, previous ?? { id: identity, kind: 'command', title: row.command.slice(0, 1000),
            startedAt: start?.processId === processId ? start.startedAt : timestamp(undefined, this.now), status: 'running' });
        }
        cursor = readString(page.nextCursor);
        if (cursor && (cursors.has(cursor) || cursors.size >= 10)) throw new Error('Invalid terminal cursor');
        if (cursor) cursors.add(cursor);
      } while (cursor);
    } catch (error) {
      if (revision !== this.revision) return;
      if (unsupportedList(error)) this.unsupported = true;
      if (!restoring) return;
      found.clear();
    } finally {
      if (revision === this.revision) this.finished = undefined;
    }
    // A missing terminal is not an exit receipt. Only attachment reconciles lost commands;
    // a live completion can still be in flight when the terminal disappears from the list.
    let changed = false;
    if (restoring) {
      for (const id of this.running.keys()) if (!found.has(id)) {
        this.running.delete(id);
        changed = true;
      }
    }
    for (const [id, task] of found) {
      if (this.running.has(id) || finished.has(id) || this.ended.some(done => done.id === id)) continue;
      this.running.set(id, task);
      changed = true;
    }
    if (changed) this.changed();
  }
}
