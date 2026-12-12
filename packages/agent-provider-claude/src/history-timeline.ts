import type { ProviderObservation } from '@orchardworks/agent-provider-sdk';
import { unknownNativeEventLine } from '@orchardworks/agent-provider-sdk';
import type { ClaudeTimelineMessage } from './catalog.js';
import { ClaudeImageRegistry } from './images.js';
import { unknownClaudeMessage, unknownClaudeRecord } from './native-kinds.js';
import { ClaudeEventProjector } from './projector.js';

export class ClaudeTimelineError extends Error {}

/** Whether the adapter knows a native message or transcript record; one it does not know is a diagnostic and no row (gap 10). */
export function claudeNativeKnown(message: unknown, delivery: 'live' | 'history', onDiagnostic?: (line: string) => void): boolean {
  const kind = delivery === 'live' ? unknownClaudeMessage(message) : unknownClaudeRecord(message);
  if (kind === undefined) return true;
  try { onDiagnostic?.(unknownNativeEventLine('claude', kind, delivery, kind === '(unreadable)' ? 'unreadable' : 'unknown_kind')); } catch { /* Diagnostics cannot interrupt native observation. */ }
  return false;
}

/**
 * The history observations of a session's transcript rows, in transcript order: what a resumed session shows before its history
 * boundary. A row names the turn it belongs to, and its observations carry it. A projector that already holds the state of earlier rows
 * continues them (the transcript follow).
 */
export function projectClaudeHistory(sessionId: string, messages: readonly ClaudeTimelineMessage[], images: ClaudeImageRegistry,
  onDiagnostic?: (line: string) => void, projector = new ClaudeEventProjector(sessionId, 'history', images)): ProviderObservation[] {
  return messages.flatMap(message => claudeNativeKnown(message, 'history', onDiagnostic) ? projector.project(message).map(observation => message.turnId && observation.type === 'observation'
    && observation.event.type !== 'runtime_updated' && observation.event.type !== 'thread_started' ? { ...observation, event: { ...observation.event, turnId: message.turnId } } : observation) : []);
}
