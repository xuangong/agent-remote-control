import type { SessionStageRecord } from '@orchardworks/agent-remote-protocol';

/**
 * Stages: the timed steps of one request, so a slow or failed open can say where it spent its time or stopped.
 *
 * Contract.
 * - S1 `run(name, work)` records the start, the end, the duration and the outcome of one stage and settles as `work` does: its value, or its error.
 * - S2 The outcome is `ok`, `timeout` for an error whose code names a timeout or an unresponsive native CLI, otherwise `failed`. A stage still running reads `pending`
 *   with the time it has run so far.
 * - S3 A failure is remembered against the innermost stage it passed through (`failedStage`), so the code of an answer is chosen by place, not by text.
 * - S4 Stages may nest; each is one record, in the order they started, so a stage that holds others lasts at least as long as they do.
 * - S5 At most 24 stages are kept; later ones still run, unrecorded.
 *
 * Ports: the clock.
 */
const failures = new WeakMap<object, string>();

/** The name of the stage a failure passed through first, when it passed through one. */
export function failedStage(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null ? failures.get(error) : undefined;
}

const isTimeout = (error: unknown): boolean => {
  const code = typeof error === 'object' && error !== null && 'code' in error ? (error as { code?: unknown }).code : undefined;
  return typeof code === 'string' && /timeout|unresponsive/.test(code);
};

export interface Stages {
  run<T>(name: string, work: () => Promise<T> | T): Promise<T>;
  records(): SessionStageRecord[];
  /** The innermost stage still running, if any. */
  running(): string | undefined;
}

export const MAX_STAGES = 24;

export function createStages(now: () => number): Stages {
  const origin = now();
  const rows: Array<{ name: string; start: number; end?: number; outcome?: 'ok' | 'failed' | 'timeout' }> = [];
  const active: string[] = [];
  return {
    async run(name, work) {
      const row = rows.length < MAX_STAGES ? { name, start: now() } as (typeof rows)[number] : undefined;
      if (row) rows.push(row);
      active.push(name);
      try {
        const value = await work();
        if (row) { row.end = now(); row.outcome = 'ok'; }
        return value;
      } catch (error) {
        if (row) { row.end = now(); row.outcome = isTimeout(error) ? 'timeout' : 'failed'; }
        if (typeof error === 'object' && error !== null && !failures.has(error)) failures.set(error, name);
        throw error;
      } finally { active.splice(active.lastIndexOf(name), 1); }
    },
    records() {
      const at = now();
      return rows.map(row => ({ name: row.name, startedAtMs: Math.max(0, row.start - origin), durationMs: Math.max(0, (row.end ?? at) - row.start), outcome: row.outcome ?? 'pending' as const }));
    },
    running() { return active.at(-1); },
  };
}
