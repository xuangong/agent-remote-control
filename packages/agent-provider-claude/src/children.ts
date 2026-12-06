import type { AgentChildSession } from '@orchardworks/agent-provider-sdk';
import { ClaudeChildSession } from './child-session.js';
import type { ClaudeCatalog } from './catalog.js';
import { childTranscriptStatus } from './child-transcript.js';
import { record } from './projector.js';

interface Child { taskId: string; view: ClaudeChildSession; background: boolean; refresh?: Promise<void>; toolCalls: Set<string>; notifiedAt: number; modifiedAt?: number }
const text = (value: unknown): string | undefined => typeof value === 'string' && value.trim() ? value : undefined;
const terminal = (status: unknown): AgentChildSession['status'] | undefined => status === 'failed' ? 'failed'
  : ['completed', 'stopped', 'killed'].includes(String(status)) ? 'closed' : undefined;

/** Time and the repeating check of running children's transcripts; a test drives both. */
export interface ClaudeChildrenClock { now(): number; every(ms: number, run: () => void): () => void }
const systemClock: ClaudeChildrenClock = { now: () => Date.now(), every: (ms, run) => {
  const timer = setInterval(run, ms); timer.unref?.(); return () => clearInterval(timer);
} };
/** How often the transcripts of running children are read again. */
export const CHILD_CHECK_MS = 15_000;
/** A child's activity time reaches the parent's runtime at most this often while frames arrive. */
const ACTIVITY_NOTICE_MS = 60_000;

/**
 * Native task identity and direct-parent ownership remain local to the adapter. A child's state follows its own transcript: a
 * background child outlives the call and the turn that started it, so running children are read again until their transcript, a task
 * notification or the end of the native process says they ended.
 */
export class ClaudeChildren {
  private readonly children = new Map<string, Child>();
  private readonly calls = new Map<string, Child>();
  private closed = false;
  private stopChecks?: () => void;
  private checking = false;
  constructor(private readonly parentId: string, private readonly cwd: string | undefined, private readonly catalog: ClaudeCatalog,
    private readonly changed: () => void,
    /** A child that was running has ended: what it asked of the person is not waited for any more. `agentId` and `toolCalls` name its requests. */
    private readonly ended: (child: { agentId: string; toolCalls: ReadonlySet<string> }) => void = () => {},
    private readonly clock: ClaudeChildrenClock = systemClock) {}

  descriptors(): AgentChildSession[] { return [...this.children.values()].map(({ view }) => ({ ...view.descriptor })); }

  private declare(taskId: string, title: string, status: 'running' | 'closed' = 'running', observation: AgentChildSession['observation'] = 'live'): Child {
    const nativeSessionId = `claude-child:${encodeURIComponent(this.parentId)}:${encodeURIComponent(taskId)}`;
    const now = new Date(this.clock.now()).toISOString();
    const descriptor: AgentChildSession = { nativeSessionId, title, createdAt: now, updatedAt: now, status, observation };
    const child = { taskId, view: new ClaudeChildSession(descriptor, this.cwd), background: false, toolCalls: new Set<string>(), notifiedAt: this.clock.now() };
    this.children.set(taskId, child);
    return child;
  }

  /** The children of a resumed session, each in the state its transcript shows; their conversations are read when opened. */
  async restore(): Promise<void> {
    const now = this.clock.now();
    for (const saved of await this.catalog.childStates?.(this.parentId) ?? []) {
      if (saved.nested || this.children.has(saved.id)) continue;
      const child = this.declare(saved.id, saved.title ?? 'Saved Claude subagent', childTranscriptStatus(saved, now), 'saved_history');
      child.modifiedAt = saved.modifiedAt;
      child.view.descriptor.updatedAt = new Date(saved.modifiedAt).toISOString();
    }
    this.watch();
  }

  consume(message: Record<string, any>, turnId?: string): void {
    if (this.closed || message.session_id && message.session_id !== this.parentId) return;
    if (message.parent_tool_use_id) {
      const child = this.calls.get(message.parent_tool_use_id);
      if (!child) return;
      child.view.accept(message);
      const content = record(message.message) ? message.message.content : undefined;
      if (Array.isArray(content)) for (const part of content) if (record(part) && part.type === 'tool_use' && text(part.id)) child.toolCalls.add(part.id);
      this.touch(child);
      return;
    }
    if (message.type !== 'system' || !text(message.task_id)) return;
    if (message.subtype === 'task_started') {
      if (message.task_type !== 'local_agent' || message.spawn_depth != null && message.spawn_depth !== 1
        || message.ambient || message.skip_transcript) return;
      const child = this.children.get(message.task_id) ?? this.declare(message.task_id, text(message.description) ?? 'Claude subagent');
      const descriptor = child.view.descriptor;
      descriptor.status = 'running'; descriptor.observation = 'live';
      descriptor.updatedAt = new Date(this.clock.now()).toISOString();
      descriptor.title = text(message.description) ?? descriptor.title;
      descriptor.description = text(message.prompt) ?? descriptor.description;
      descriptor.role = text(message.subagent_type) ?? descriptor.role;
      descriptor.parentTurnId ??= turnId;
      child.background = message.is_backgrounded === true;
      if (text(message.tool_use_id)) {
        descriptor.parentCallId ??= message.tool_use_id;
        this.calls.set(message.tool_use_id, child);
      }
      child.view.changed(); this.changed();
      this.watch();
      return;
    }
    const child = this.children.get(message.task_id);
    if (!child) return;
    const patch = message.subtype === 'task_updated' && record(message.patch) ? message.patch : message;
    if (typeof patch.is_backgrounded === 'boolean') child.background = patch.is_backgrounded;
    const status = terminal(patch.status);
    if (status === 'closed' || status === 'failed') this.end(child, status);
  }

  /** The child ended: its state, its requests and, once native persistence settles, its saved conversation. */
  private end(child: Child, status: 'closed' | 'failed'): void {
    const descriptor = child.view.descriptor;
    descriptor.status = status;
    descriptor.observation = 'saved_history';
    descriptor.updatedAt = new Date(this.clock.now()).toISOString();
    child.view.changed(); this.changed();
    this.ended({ agentId: child.taskId, toolCalls: child.toolCalls });
    this.watch();
    // Background tasks may produce no forwarded transcript frames. Hydrate once native persistence settles.
    void this.refresh(child).catch(() => undefined);
  }

  /** A forwarded frame is activity; the parent's runtime hears of it at most once a minute. */
  private touch(child: Child): void {
    const now = this.clock.now();
    child.view.descriptor.updatedAt = new Date(now).toISOString();
    if (now - child.notifiedAt < ACTIVITY_NOTICE_MS) return;
    child.notifiedAt = now; this.changed();
  }

  /** Reads running children's transcripts again while any runs. */
  private watch(): void {
    const running = [...this.children.values()].some(({ view }) => view.descriptor.status === 'running');
    if (this.closed || !running) { this.stopChecks?.(); this.stopChecks = undefined; return; }
    this.stopChecks ??= this.clock.every(CHILD_CHECK_MS, () => { void this.check().catch(() => undefined); });
  }

  /** One read of the running children's transcripts: activity moves their time, a finished or silent transcript ends them. */
  async check(): Promise<void> {
    if (this.checking || this.closed || !this.catalog.childStates) return;
    const running = [...this.children.values()].filter(({ view }) => view.descriptor.status === 'running');
    if (!running.length) return this.watch();
    this.checking = true;
    try {
      const facts = new Map((await this.catalog.childStates(this.parentId, running.map(child => child.taskId))).map(fact => [fact.id, fact]));
      if (this.closed) return;
      const now = this.clock.now();
      let moved = false;
      for (const child of running) {
        const fact = facts.get(child.taskId);
        if (!fact || child.view.descriptor.status !== 'running') continue;
        const grew = fact.modifiedAt !== child.modifiedAt;
        child.modifiedAt = fact.modifiedAt;
        if (childTranscriptStatus(fact, now) === 'closed') { this.end(child, 'closed'); continue; }
        if (!grew) continue;
        const updatedAt = new Date(Math.max(fact.modifiedAt, Date.parse(child.view.descriptor.updatedAt ?? '') || 0)).toISOString();
        if (updatedAt !== child.view.descriptor.updatedAt) { child.view.descriptor.updatedAt = updatedAt; moved = true; }
        // A child shown from its transcript gains the rows written since it was read.
        if (child.view.descriptor.observation === 'saved_history' && child.view.observed) void this.refresh(child).catch(() => undefined);
      }
      if (moved) this.changed();
    } finally { this.checking = false; this.watch(); }
  }

  async open(nativeSessionId: string): Promise<ClaudeChildSession> {
    const child = [...this.children.values()].find(({ view }) => view.descriptor.nativeSessionId === nativeSessionId);
    if (!child) throw new Error('Claude session is not a direct child of the loaded parent.');
    if (child.view.descriptor.observation === 'saved_history') {
      await this.refresh(child);
      if (!child.view.hasHistory) throw new Error('Claude child history is unavailable. Reopen the child to retry.');
    }
    return child.view;
  }

  private refresh(child: Child): Promise<void> {
    return child.refresh ??= (async () => {
      const messages = await this.catalog.childMessages?.(this.parentId, child.taskId) ?? [];
      if (messages.some((message) => message.parent_agent_id != null)) throw new Error('Claude child ownership changed.');
      if (messages.length) child.view.reconcileHistory(messages);
    })().finally(() => { child.refresh = undefined; });
  }

  finishTurn(): void {
    for (const child of this.children.values()) {
      if (child.background || child.view.descriptor.observation !== 'live' || child.view.descriptor.status !== 'running') continue;
      // The root result ends foreground observation. It says nothing about background tasks.
      this.end(child, 'closed');
    }
    this.watch();
  }

  async close(): Promise<void> {
    this.closed = true;
    this.stopChecks?.(); this.stopChecks = undefined;
    for (const { view } of this.children.values()) {
      if (view.descriptor.status !== 'failed') view.descriptor.status = 'closed';
      view.descriptor.observation = 'saved_history'; view.changed();
    }
    await Promise.all([...this.children.values()].map(({ view }) => view.close()));
  }
}
