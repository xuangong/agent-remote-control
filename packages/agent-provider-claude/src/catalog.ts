import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import type { SDKSessionInfo, SessionMessage } from '@anthropic-ai/claude-agent-sdk';
import type { AgentHistoryPage, AgentHistoryQuery, AgentNativePrefixTarget } from '@orchardworks/agent-provider-sdk';
import type { ClaudePromptEditBoundary } from './prompt-edit.js';
import type { ClaudeChildTranscriptFacts } from './child-transcript.js';
import { transcriptFile } from './prompt-edit.js';
import { openTranscriptFile, type TranscriptFile } from './transcript-file.js';

/** A conversation row annotated with the turn it belongs to; rows before the first prompt after compaction have none. */
export type ClaudeTimelineMessage = SessionMessage & { turnId?: string };

export interface ClaudeCatalog {
  list(): Promise<SDKSessionInfo[]>;
  rename?(sessionId: string, title: string): Promise<void>;
  info(sessionId: string): Promise<SDKSessionInfo | undefined>;
  messages(sessionId: string): Promise<SessionMessage[]>;
  /** Conversation rows for presentation, including input the native runtime folded into a running turn. */
  timelineMessages?(sessionId: string): Promise<ClaudeTimelineMessage[]>;
  /** The uuids of the rows `timelineMessages` reads, newest last: what a resume would hold of the transcript. */
  records?(sessionId: string): Promise<string[]>;
  /** Reads, branches and checks a prompt-edit prefix in the configured native home. */
  promptEdit?: {
    inspect(target: AgentNativePrefixTarget): Promise<ClaudePromptEditBoundary>;
    fork(target: AgentNativePrefixTarget): Promise<{ cwd: string; sessionId: string | null }>;
    verify(target: AgentNativePrefixTarget, candidate: string): Promise<void>;
  };
  /** The session's transcript file opened for ranged reads, in the process that asks; undefined when the session has none. */
  transcript?(sessionId: string): Promise<TranscriptFile | undefined>;
  history?(sessionId: string, query: AgentHistoryQuery): Promise<AgentHistoryPage>;
  childMessages?(sessionId: string, childId: string): Promise<SessionMessage[]>;
  /** What the files of the session's subagents say of their state, without their conversations; `ids` limits the read. */
  childStates?(sessionId: string, ids?: readonly string[]): Promise<ClaudeChildTranscriptFacts[]>;
}

/** SDK catalog APIs read process.env; a helper isolates each configured native home. */
/** The worker runs from the build; a test that loads this module from the sources finds it beside them. */
const catalogWorker = new URL(import.meta.url.endsWith('.ts') ? '../dist/catalog-worker.js' : './catalog-worker.js', import.meta.url);

export function createClaudeCatalog(env: NodeJS.ProcessEnv, timeout: number): ClaudeCatalog {
  async function execute<T>(operation: string, sessionId?: string, argument?: string): Promise<T> {
    if (operation === 'history' && (!Number.isFinite(timeout) || timeout <= 0)) throw new Error('Claude source history requires a positive process deadline.');
    const { stdout } = await promisify(execFile)(process.execPath,
      [...(operation === 'history' ? ['--max-old-space-size=192'] : []), fileURLToPath(catalogWorker), operation, ...(sessionId ? [sessionId] : []), ...(argument ? [argument] : [])],
      { env: { ...process.env, ...env }, timeout, maxBuffer: operation === 'history' ? 512 * 1024 : 32 * 1024 * 1024, encoding: 'utf8' })
      .catch(() => { throw new Error('Claude native catalog is unavailable.'); });
    return JSON.parse(stdout) as T;
  }
  async function promptEdit<T>(operation: 'inspect' | 'fork' | 'verify', target: AgentNativePrefixTarget, candidate?: string): Promise<T> {
    const result = await execute<{ result?: T; error?: string }>(`prompt-edit-${operation}`, target.nativeSessionId, JSON.stringify({ target, ...(candidate ? { candidate } : {}) }));
    if (result.error || result.result === undefined) throw new Error(result.error ?? 'Claude prompt editing is unavailable.');
    return result.result;
  }
  return { rename: (id, title) => execute<void>('rename', id, title), list: () => execute('list'), info: async (id) => await execute<SDKSessionInfo | null>('info', id) ?? undefined,
    history: async (id, query) => {
      const result = await execute<{ page?: AgentHistoryPage; error?: string }>('history', id, JSON.stringify(query));
      if (!result.page || result.error) throw new Error(result.error ?? 'Claude source history is unavailable.');
      return result.page;
    },
    transcript: async id => { const path = await transcriptFile(id, { ...process.env, ...env }); return path ? openTranscriptFile(path) : undefined; },
    promptEdit: {
      inspect: target => promptEdit('inspect', target),
      fork: target => promptEdit('fork', target),
      verify: async (target, candidate) => { await promptEdit('verify', target, candidate); },
    },
    messages: (id) => execute('messages', id), timelineMessages: (id) => execute('timeline-messages', id), records: (id) => execute('transcript-records', id), childMessages: (id, child) => execute('child-messages', id, child),
    childStates: (id, ids) => execute('child-states', id, ids ? JSON.stringify(ids) : undefined) };
}
