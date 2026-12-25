/** Shared test vectors of other packages' tests. */
export { ASSISTANT_NAME_VECTORS, type AssistantNameVector } from './testing/assistant-names.vectors.js';
export { ASSISTANT_REMINDER_VECTORS, SESSION_REMINDER_VECTORS } from './testing/reminders.vectors.js';
export { BOT_PRESENCE_VECTORS, type BotPresenceVector } from './testing/bot-presence.vectors.js';
export { MOVE_REFUSAL_VECTORS, type MoveRefusalVector } from './testing/bot-migration.vectors.js';
export { BOT_THREAD_VECTORS, THREAD_BOTS, type BotThreadVector } from './testing/bot-thread.vectors.js';
export { activityAcceptedAt0356, readsFrameAcceptedAt0356, statesFrameAcceptedAt0358 } from './testing/old-readers.js';

/** The same provider thread is explicitly attached on both Hosts. */
export const SESSION_DRAFT_COPY = {
  sourceHostId: 'host', targetHostId: 'new', providerId: 'codex', nativeSessionId: 'one', sourceRevision: 1_000,
} as const;
