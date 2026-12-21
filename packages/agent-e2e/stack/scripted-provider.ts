/**
 * A scripted provider for the e2e stack: sessions whose history and replies a flow decides.
 *
 * Contract. `scriptedProvider()` returns the Controller registration and a handle per session. A session starts with its native
 * `history`: plain rows, or the observations of a recording (`recordedHistory`). A message sent to it is echoed as a user row and
 * answered by `answer(text)` as an assistant row, immediately, after `replyDelayMs`, or streamed in pieces; a flow can hold the echo
 * (`hold`) to look at a message while it is pending. Native history is what a terminal and a reopened session read: `write` adds a row the
 * running session sees live, `terminalWrite` adds rows only to the native history, as a terminal does while the Controller's session
 * follows its own last message (the provider then reports the divergence, as the Claude one does, and the Controller reads it again).
 * `terminalTakes` makes a terminal the native owner of a session (the Controller lets the session go and refuses sends until a person takes it
 * back). `cliOutlivesController` leaves a session held by its CLI across a Controller restart, until `cliOutsideEnds`; `cliKilled` kills it with the Controller, and the reply it streamed never reaches the native history. `fork` adds a session
 * whose history is a copy of another's, as a terminal fork does. Item keys are stable per session and position,
 * so a reload shows the same rows. The provider reads nothing outside this process.
 *
 * `turns(text)` scripts a whole turn instead of one answer: tool calls that run for a while and complete with an output, approvals that wait for the
 * page's answer (`respondToInteraction`), and replies. Every row of the turn carries one turn id; the session reports itself running with that
 * active turn until the turn ends, as a real provider does, and a denied approval ends it.
 *
 * `slowResume(ms)` makes every later open of a session take `ms`, as a cold native resume does, and `opens(id)` counts the opens the Controller made.
 * `failOpens(id, code)` makes every later open of that session fail with the runtime error `code`, as a CLI that does not answer does; no code lets it open again.
 */
import { createHash, randomUUID } from 'node:crypto';
import { AgentOperationRejectedError, AgentRuntimeError, UNDECLARED_PROVIDER_BEHAVIOUR, type AgentMessageOptions, type AgentRuntimeErrorCode, type AgentBackgroundTask, type AgentGoalRequest, type AgentSessionGoal, type AgentSessionTool, parseAgentPreparedTextInput, serializeAgentPreparedTextInput, type AgentInteractionResponse, type AgentProviderAdapter, type AgentToolDetail, type AgentSessionNativeEvidence, type ProviderObservation, type ProviderStreamItem } from '@orchardworks/agent-provider-sdk';
import type { AgentHostDirectory, AgentHostProviderRegistration } from '@orchardworks/agent-remote-controller';
import { NativeSessionOwnerError, type NativeOwnerIdentity } from '@orchardworks/agent-remote-controller/testing';
import { ScriptedSession } from '@orchardworks/agent-remote-fixtures';

export const SCRIPTED_PROVIDER = 'scripted';

/** `key` names the row for good: it keeps its item key when the rows before it change. Without one the key is the row's position. */
export interface ScriptedRow { role: 'user' | 'assistant'; text: string; key?: string; turnId?: string }
/** One entry of a native history: a plain row, or an observation a real CLI produced (see `recordedHistory`). */
export type HistoryEntry = ScriptedRow | { observation: ProviderObservation };

/** The history of a recording: the observations of the session read again, in the order the provider gave them. */
export function recordedHistory(recording: { reread: ProviderObservation[] }): HistoryEntry[] {
  return recording.reread.map(observation => ({ observation: { ...observation, delivery: 'history' as const } }));
}

/** A timeline observation of one completed item of a scripted session. `completes` false gives a piece of a streamed item. */
export function row(providerId: string, delivery: 'history' | 'live', key: string, entry: ScriptedRow, sequence: number, completes = true, piece = 0): ProviderObservation {
  return {
    type: 'observation', sourceKey: `${delivery}:${key}:${piece}`, occurredAt: 1_725_000_000_000 + sequence, delivery,
    event: { type: 'timeline', provider: providerId, turnId: entry.turnId ?? `turn-${Math.ceil(sequence / 2)}`,
      item: { type: entry.role === 'user' ? 'user_message' : 'assistant_message', text: entry.text, messageId: key } },
    itemIdentity: completes ? { key, completes: true } : { key },
  };
}

/** A tool detail as a flow writes it: a command string is a shell command, an object is the detail itself. */
export type ScriptedToolInput = string | AgentToolDetail;
/** One step of a scripted turn (`ScriptedProviderOptions.turns`). */
export type ScriptedStep =
  /** A tool call: a running `tool_call` row, then, after `ms`, the same item completed with `output`. */
  | { tool: string; input: ScriptedToolInput; output: string; ms?: number }
  /** A pending `tool_approval` of `command`; the turn waits until the page answers it. Allow goes on; deny or cancel ends the turn. */
  | { approval: string; command: string; toolName?: string }
  /** A pending `question` with one single-choice question that also takes free text; the turn goes on once the page answers it. */
  | { question: string; options: readonly string[] }
  /**
   * An assistant message. With `streamMs` it streams: its first piece, then after `streamMs` the completed item, and the native history
   * records it as it completes, so the session read again dates it `streamMs` later than its first live piece, as a CLI's transcript does.
   */
  | { reply: string; streamMs?: number }
  /** The turn stays running until input steered into it arrives (a provider with `steer`), then answers `Following: <input>`; input that came earlier is taken first. */
  | { awaitSteer: true }
  /** Background work the turn starts and leaves running (needs `background`): the session counts `tasks` of it until its runtime ends. */
  | { background: number }
  /** A background task the turn starts and leaves running, listed in the runtime info as a CLI reports it (needs `background`); `endBackground` ends it. */
  | { backgroundTask: { id: string; title: string; kind?: AgentBackgroundTask['kind'] } }
  /** The turn fails with the CLI's own words, as one that cannot run its model does: `turn_failed` with `fail` as its error ends it. */
  | { fail: string }
  /** What the turn used, reported when it completes (cumulative within the turn). */
  | { usage: { inputTokens?: number; cachedInputTokens?: number; cacheCreationInputTokens?: number; outputTokens?: number } };

const toolDetail = (input: ScriptedToolInput): AgentToolDetail => typeof input === 'string' ? { type: 'shell', command: input } : input;

export interface ScriptedSessionHandle {
  readonly nativeSessionId: string;
  readonly title: string;
  readonly sent: string[];
  /** The input that joined a turn while it was running (`steer`), as opposed to starting one. */
  readonly joined: string[];
  /** Whether a scripted turn is running now. */
  isRunning(): boolean;
  /** A row the way the running session adds it: the page sees it live and the native history keeps it. */
  write(role: ScriptedRow['role'], text: string): void;
}

export interface ScriptedProviderOptions {
  /** The adapter follows a session's history as it grows without opening it (`followNativeTimeline`), so the Controller's transcript watcher runs. */
  nativeTimeline?: boolean;
  /** Sessions that exist when the Controller starts, with their history. */
  sessions?: Record<string, { title: string; history: HistoryEntry[] }>;
  providerId?: string;
  displayName?: string;
  answer?(text: string): string;
  /** A definitive refusal before the session accepts or records the input. */
  rejectInput?(text: string): string | undefined;
  /** Steps of the turn a sent text starts; when it returns steps, they replace `answer` for that text, and undefined leaves the text to `answer`. */
  turns?(text: string): ScriptedStep[] | undefined;
  replyDelayMs?: number;
  /** How long a resume may take before the Controller gives it up, declared as the adapter's `behaviour.resume.deadlineMs`; unset declares nothing (30 s). */
  resumeDeadlineMs?: number;
  /** The state the directory's catalog lists a session it does not hold open with: `idle` by default, or `unknown`, as Claude Code's catalog lists every session. */
  catalogState?: 'idle' | 'unknown';
  /** Answer in two pieces, as a model streams: the page shows the first before the second arrives. */
  stream?: boolean;
  /**
   * Makes the provider a successor target: it creates empty sessions, reports readiness, and takes a prepared input (the first message
   * after a handoff carries the quoted history). `workspace` is the directory the Controller's execution policy allows; `beforeCreate`
   * runs before a successor is created, so a flow can hold the handoff half done.
   */
  succession?: { workspace: string; beforeCreate?(): Promise<void> };
  /** A folder the directory offers as a workspace to browse and start sessions in; the Controller's execution policy has to allow it. */
  workspaceRoot?: string;
  /**
   * Sessions take tools as a namespace while they run (`live`), as Claude Code does: the Controller's tools reach them when they
   * open, are created or change, and a flow calls one in the model's place with `useTool`.
   */
  tools?: boolean;
  /**
   * Native subagents a session reports in its runtime info, by the parent's native session id, as Codex threads or Claude tasks are. The Host
   * attaches one as the parent's child (`openChild`); it is no session of the directory's catalog. A child takes messages like any session.
   */
  children?: Record<string, ReadonlyArray<{ id: string; title: string }>>;
  /** The working directory sessions report, as a real CLI does: Team seats, tasks and bots start where it is. */
  cwd?: string;
  /** The model sessions report in their runtime info, as a real CLI does: a bot's turn is priced by it. */
  model?: string;
  /**
   * Sessions have a `/goal` command, as Claude Code and Codex do: it sets, pauses, resumes and clears the session's goal, which the session
   * reports in its runtime info and keeps across a reopen. A flow plays the CLI's own checks of it with `goal`.
   */
  goals?: boolean;
  /** The adapter declares goals a program may set (`sessionGoals`), as Codex does, so a bot's goal on its sessions is kept by the CLI; needs `goals`. */
  nativeGoals?: boolean;
  /**
   * Sessions take input into a turn that is running (`capabilities.steer`) and stop a turn (`cancel`), as Claude Code does: a turn waiting on `awaitSteer`
   * ends with that input; input no step takes waits in the queue and runs as the next turn once the running one ends.
   */
  steer?: boolean;
  /** The adapter declares that it keeps a session read-only (`sessionAccess.readOnly`), as Claude Code and Codex do: a bot's self-review needs it. */
  readOnly?: boolean;
  /**
   * Sessions count the background work a turn left running (`{ background: n }`), as Claude Code counts its background commands, monitors and subagents
   * (`activeChildren`). The count lives with the session's runtime: a Controller restart, which ends the runtime, ends that work too.
   */
  background?: boolean;
  /** The native process a session runs, as a provider that starts one reports it: its pid and whether it is running. Sessions it returns nothing for have no process. */
  nativeProcess?(nativeSessionId: string): { pid: number; alive: boolean; ageMs?: number } | undefined;
}

export function scriptedProvider(options: ScriptedProviderOptions = {}) {
  const providerId = options.providerId ?? SCRIPTED_PROVIDER;
  const answer = options.answer ?? (text => `Echo: ${text}`);
  interface Native { title: string; history: HistoryEntry[]; createdAt: string; updatedAt: string; diverged: boolean }
  const known = new Map<string, Native>();
  /** How many times the Controller opened each session, and how long an open takes (`slowResume`). */
  const opened = new Map<string, number>();
  let resumeDelayMs = 0;
  /** The slow resumes still running, which `resumesEnded()` waits for. */
  const resuming = new Set<Promise<void>>();
  /** Sessions whose opens fail, with the runtime error code they fail with (`failOpens`). */
  const failing = new Map<string, AgentRuntimeErrorCode>();
  /** Subagents: opened through their parent only, and never listed. */
  const childKnown = new Map<string, Native>();
  const startedAt = Date.parse('2026-11-18T00:00:00.000Z');
  for (const [id, session] of Object.entries(options.sessions ?? {})) known.set(id, { ...session, history: [...session.history], createdAt: new Date(startedAt).toISOString(), updatedAt: new Date(startedAt).toISOString(), diverged: false });
  /** The subagents each session reports, by the parent's native session id: the given ones, and those a flow starts later (`startChild`). */
  const childrenOf = new Map<string, Array<{ id: string; title: string }>>(Object.entries(options.children ?? {}).map(([parent, children]) => [parent, [...children]]));
  const knowChild = (child: { id: string; title: string }) => childKnown.set(child.id, { title: child.title, history: [{ role: 'assistant', text: `${child.title} is working.` }],
    createdAt: new Date(startedAt).toISOString(), updatedAt: new Date(startedAt).toISOString(), diverged: false });
  for (const children of childrenOf.values()) for (const child of children) knowChild(child);
  /** Each open session's report of a change to its runtime info. */
  const runtimeReporters = new Map<string, () => void>();
  /** The background tasks each session lists, by its native session id (`startBackground`, `endBackground`). */
  const backgroundOf = new Map<string, AgentBackgroundTask[]>();
  const runningBackground = (id: string) => (backgroundOf.get(id) ?? []).filter(task => task.status === 'running').length;
  const startBackground = (id: string, task: { id: string; title: string; kind?: AgentBackgroundTask['kind'] }) => {
    backgroundOf.set(id, [...(backgroundOf.get(id) ?? []).filter(item => item.id !== task.id), { id: task.id, kind: task.kind ?? 'command', title: task.title, startedAt: new Date().toISOString(), status: 'running' }]);
    runtimeReporters.get(id)?.();
  };
  const live = new Map<string, ScriptedSessionHandle & ScriptedSession>();
  /** What kills each open session's CLI (`cliKilled`), and the history entries a killed CLI never wrote, which no read returns. */
  const kills = new Map<string, () => void>();
  const unwritten = new WeakSet<HistoryEntry>();
  /** What each session was given by the Controller: its instructions and its tools, as it opened, was created or was changed. */
  const given = new Map<string, { instructions?: string; tools: AgentSessionTool[] }>();
  const give = (id: string, extensions: { instructions?: string; tools?: readonly AgentSessionTool[]; toolNamespaces?: readonly { tools: readonly AgentSessionTool[] }[] } | undefined) => {
    if (!options.tools || !extensions) return;
    given.set(id, { ...(extensions.instructions ? { instructions: extensions.instructions } : {}), tools: [...(extensions.tools ?? []), ...(extensions.toolNamespaces ?? []).flatMap(namespace => namespace.tools)] });
  };
  let created = 0;
  const goalReporters = new Map<string, (goal: AgentSessionGoal | undefined) => void>();
  /** The working directory each session the page created was started in. */
  const startedIn = new Map<string, string | undefined>();
  /** The model each session the Controller created was created with. */
  const createdWith = new Map<string, string | undefined>();
  const released = new Map<string, number>();
  let held: Promise<void> | undefined;
  const owners = new Map<string, NativeOwnerIdentity>();
  /** The goal of each session, which the native session keeps: a reopened session reports it again. */
  const goals = new Map<string, AgentSessionGoal>();
  const goalActions = (status: AgentSessionGoal['status']): NonNullable<AgentSessionGoal['actions']> => status === 'active'
    ? [{ kind: 'pause', commandId: 'goal', args: 'pause' }, { kind: 'clear', commandId: 'goal', args: 'clear' }]
    : status === 'paused' ? [{ kind: 'resume', commandId: 'goal', args: 'resume' }, { kind: 'clear', commandId: 'goal', args: 'clear' }] : [];
  let handoff: ((nativeSessionId: string, next: NativeOwnerIdentity) => Promise<void>) | undefined;

  const observation = (id: string, entry: HistoryEntry, at: number, delivery: 'history' | 'live'): ProviderObservation =>
    'observation' in entry ? { ...entry.observation, delivery } : row(providerId, delivery, `${id}:${entry.key ?? `h${at}`}`, entry, at);

  const open = (nativeSessionId: string): ScriptedSession => {
    const saved = known.get(nativeSessionId) ?? childKnown.get(nativeSessionId);
    if (!saved) throw new AgentRuntimeError('native_session_unavailable', `No scripted session ${nativeSessionId}.`);
    saved.diverged = false;
    const items: ProviderStreamItem[] = [...saved.history.flatMap((entry, at) => unwritten.has(entry) ? [] : [observation(nativeSessionId, entry, at + 1, 'history')]), { type: 'history_boundary' }];
    const base = new ScriptedSession(providerId, nativeSessionId, items);
    const sent: string[] = [];
    const write = (role: ScriptedRow['role'], text: string) => {
      saved.history.push({ role, text });
      saved.updatedAt = new Date().toISOString();
      base.push(row(providerId, 'live', `${nativeSessionId}:h${saved.history.length}`, { role, text }, saved.history.length));
    };
    /**
     * The answer as a model streams it: two pieces under one item key, then the completed item. It takes its place in the history as it
     * starts, as a native transcript does, so a message written while it streams comes after it with a key of its own.
     */
    const writeStreamed = (text: string) => {
      const half = Math.ceil(text.length / 2);
      const entry = { role: 'assistant' as const, text: text.slice(0, half) };
      saved.history.push(entry); saved.updatedAt = new Date().toISOString();
      const at = saved.history.length;
      const key = `${nativeSessionId}:h${at}`;
      base.push(row(providerId, 'live', key, { role: 'assistant', text: text.slice(0, half) }, at, false, 1));
      setTimeout(() => {
        base.push(row(providerId, 'live', key, { role: 'assistant', text: text.slice(half) }, at, false, 2));
        entry.text = text; saved.updatedAt = new Date().toISOString();
        base.push(row(providerId, 'live', key, { role: 'assistant', text: '' }, at, true, 3));
      }, options.replyDelayMs ?? 300);
    };
    /** A scripted turn: the rows and state events of a real provider's turn, under one turn id. */
    const pendingApprovals = new Map<string, (response: AgentInteractionResponse) => void>();
    let eventCount = 0, status: 'idle' | 'running' = 'idle', backgroundTasks = 0;
    /** Input that joined the running turn, and the step waiting for it. */
    const steered: string[] = [], joined: string[] = [];
    let steerArrived: (() => void) | undefined;
    /** A stop of the running turn (`steer` sessions): the turn ends canceled at its next step, and a step that waits ends its wait. */
    let stopRequested = false, stopWait: (() => void) | undefined;
    /** The CLI was killed (`cliKilled`): the turn it ran says nothing more, and the reply it streamed never reaches the native history. */
    let killed = false;
    const streaming = new Set<HistoryEntry>();
    kills.set(nativeSessionId, () => {
      killed = true;
      // The entry keeps its place, so the rows written after it keep keys of their own, as a CLI's message ids never repeat.
      for (const entry of streaming) unwritten.add(entry);
      saved.updatedAt = new Date().toISOString();
      stopWait?.(); steerArrived?.();
    });
    const pause = (ms: number) => new Promise<void>(resolve => { const timer = setTimeout(resolve, ms); stopWait = () => { clearTimeout(timer); resolve(); }; });
    /** Input Claude Code queued behind the running turn (steered, and taken by no step of it) runs as the next turn once that turn ends. */
    const takeQueued = () => { const next = steered.shift(); if (next !== undefined) take(next); };
    const runtimeInfo = () => ({ providerId, sessionId: nativeSessionId, status, ...(backgroundOf.get(nativeSessionId)?.length ? { backgroundTasks: structuredClone(backgroundOf.get(nativeSessionId)!) } : {}), ...(childrenOf.get(nativeSessionId)?.length ? { childSessions: childrenOf.get(nativeSessionId)!.map(child => ({ nativeSessionId: child.id, title: child.title, createdAt: new Date(startedAt).toISOString(), status: 'running' as const, observation: 'live' as const })) } : {}), ...(goals.has(nativeSessionId) ? { goal: structuredClone(goals.get(nativeSessionId)!) } : {}), ...(options.model ? { model: options.model } : {}), ...(options.succession ? { cwd: options.succession.workspace } : options.workspaceRoot ? { cwd: startedIn.get(nativeSessionId) ?? options.workspaceRoot } : options.cwd ? { cwd: startedIn.get(nativeSessionId) ?? options.cwd } : {}),
      persistence: { providerId, sessionId: nativeSessionId, opaque: '{}' } });
    const playTurn = async (text: string, steps: ScriptedStep[]) => {
      // A turn belongs to the native transcript across runtime restarts. Only new turns get a new identity.
      const turnId = randomUUID();
      const emit = (event: ProviderObservation['event'], sourceKey: string, itemIdentity?: ProviderObservation['itemIdentity']) =>
        base.push({ type: 'observation', sourceKey: `live:${turnId}:${sourceKey}:${++eventCount}`, occurredAt: Date.now(), delivery: 'live', event, ...(itemIdentity ? { itemIdentity } : {}) });
      const running = (next: typeof status) => {
        status = next;
        emit({ type: 'runtime_updated', provider: providerId, runtimeInfo: runtimeInfo(), activeTurnId: next === 'running' ? turnId : null }, `runtime-${next}`);
      };
      running('running');
      const message = (role: ScriptedRow['role'], body: string) => {
        const key = `${nativeSessionId}:h${saved.history.length + 1}`;
        saved.history.push({ role, text: body, turnId }); saved.updatedAt = new Date().toISOString();
        emit({ type: 'timeline', provider: providerId, turnId, item: { type: role === 'user' ? 'user_message' : 'assistant_message', text: body, messageId: key } }, key, { key, completes: true });
      };
      let used: Extract<ScriptedStep, { usage: unknown }>['usage'] | undefined;
      emit({ type: 'turn_started', provider: providerId, turnId }, 'turn-started');
      message('user', text);
      stopRequested = false;
      for (const [index, step] of steps.entries()) {
        const callId = `${nativeSessionId}:${turnId}:c${index}`;
        if (stopRequested) break;
        if ('fail' in step) { emit({ type: 'turn_failed', provider: providerId, turnId, error: step.fail }, 'turn-failed'); running('idle'); return; }
        if ('reply' in step && step.streamMs) {
          const key = `${nativeSessionId}:h${saved.history.length + 1}`, item = { type: 'assistant_message' as const, text: step.reply, messageId: key };
          const entry: HistoryEntry = { role: 'assistant', turnId, text: step.reply, key: key.slice(nativeSessionId.length + 1) };
          saved.history.push(entry); streaming.add(entry);
          emit({ type: 'timeline', provider: providerId, turnId, item: { ...item, text: step.reply.slice(0, Math.ceil(step.reply.length / 2)) } }, `${key}:piece`, { key });
          await pause(step.streamMs);
          streaming.delete(entry);
          if (killed) return;
          if (stopRequested) break;
          const completed = { type: 'observation' as const, sourceKey: `history:${key}`, occurredAt: Date.now(), delivery: 'history' as const,
            event: { type: 'timeline' as const, provider: providerId, turnId, item }, itemIdentity: { key, completes: true as const } };
          saved.history[saved.history.indexOf(entry)] = { observation: completed }; saved.updatedAt = new Date().toISOString();
          emit(completed.event, key, { key, completes: true });
        } else if ('reply' in step) message('assistant', step.reply);
        else if ('usage' in step) used = step.usage;
        else if ('background' in step) backgroundTasks = step.background;
        else if ('backgroundTask' in step) startBackground(nativeSessionId, step.backgroundTask);
        else if ('awaitSteer' in step) {
          while (!steered.length && !stopRequested) await new Promise<void>(resolve => { steerArrived = resolve; });
          if (stopRequested) break;
          const input = steered.shift()!;
          message('user', input); message('assistant', `Following: ${input}`);
        }
        else if ('tool' in step) {
          const item = { type: 'tool_call' as const, callId, name: step.tool, detail: toolDetail(step.input) };
          emit({ type: 'timeline', provider: providerId, turnId, item: { ...item, status: 'running', error: null } }, `${callId}:started`, { key: callId });
          if (step.ms) await new Promise(resolve => setTimeout(resolve, step.ms));
          emit({ type: 'timeline', provider: providerId, turnId, item: { ...item, status: 'completed', error: null, result: { content: [{ type: 'text', text: step.output }], exitCode: 0, durationMs: step.ms ?? 0 } } }, `${callId}:completed`, { key: callId, completes: true });
        } else if ('question' in step) {
          const requestId = `${turnId}:question-${index}`;
          const answered = new Promise<AgentInteractionResponse>(resolve => pendingApprovals.set(requestId, resolve));
          emit({ type: 'interaction_requested', provider: providerId, turnId, request: { kind: 'question', requestId, questions: [{ questionId: 'choice', header: 'Choice', prompt: step.question,
            required: true, selection: 'single', options: step.options.map(option => ({ value: option, label: option })), allowCustomText: true, allowDismiss: false }] } }, `${requestId}:requested`);
          const response = await answered;
          emit({ type: 'interaction_resolved', provider: providerId, turnId, requestId, response }, `${requestId}:resolved`, { key: `interaction:${requestId}`, completes: true, liveOnly: true });
        } else {
          const requestId = `${turnId}:approval-${index}`;
          const answered = new Promise<AgentInteractionResponse>(resolve => pendingApprovals.set(requestId, resolve));
          emit({ type: 'interaction_requested', provider: providerId, turnId, request: { kind: 'tool_approval', requestId, toolCallId: callId, toolName: step.toolName ?? 'command', summary: step.approval,
            detail: { type: 'shell', command: step.command }, allowedDecisions: ['allow', 'deny'], allowScopes: ['once'] } }, `${requestId}:requested`);
          const response = await answered;
          emit({ type: 'interaction_resolved', provider: providerId, turnId, requestId, response }, `${requestId}:resolved`, { key: `interaction:${requestId}`, completes: true, liveOnly: true });
          if (response.kind === 'tool_approval' && response.decision !== 'allow') break;
        }
      }
      if (stopRequested) emit({ type: 'turn_canceled', provider: providerId, turnId, reason: 'stopped' }, 'turn-canceled');
      else emit({ type: 'turn_completed', provider: providerId, turnId, ...(used ? { usage: { tokenScope: 'turn' as const, ...used, totalTokens: (used.inputTokens ?? 0) + (used.cachedInputTokens ?? 0) + (used.cacheCreationInputTokens ?? 0) + (used.outputTokens ?? 0) } } : {}) }, 'turn-completed');
      stopRequested = false; stopWait = undefined;
      running('idle');
      takeQueued();
    };
    /** Input that starts a turn: a scripted one, or the session's answer. */
    const take = (text: string) => {
      const steps = options.turns?.(text);
      if (steps) { void playTurn(text, steps); return; }
      write('user', text);
      if (options.stream) writeStreamed(answer(text));
      else if (options.replyDelayMs) setTimeout(() => write('assistant', answer(text)), options.replyDelayMs);
      else write('assistant', answer(text));
    };
    /** The goal as the CLI reports it after a change: one runtime update, which the page and the journal take as the state. */
    const reportGoal = (goal: AgentSessionGoal | undefined) => {
      if (goal) goals.set(nativeSessionId, { ...goal, actions: goalActions(goal.status) }); else goals.delete(nativeSessionId);
      base.push({ type: 'observation', sourceKey: `live:goal:${++eventCount}`, occurredAt: Date.now(), delivery: 'live',
        event: { type: 'runtime_updated', provider: providerId, runtimeInfo: runtimeInfo(), activeTurnId: null } });
    };
    goalReporters.set(nativeSessionId, reportGoal);
    runtimeReporters.set(nativeSessionId, () => base.push({ type: 'observation', sourceKey: `live:runtime:${++eventCount}`, occurredAt: Date.now(), delivery: 'live',
      event: { type: 'runtime_updated', provider: providerId, runtimeInfo: runtimeInfo(), activeTurnId: null } }));
    const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
    let epoch = 0, preparations = 0;
    const evidence = (workspace: string): AgentSessionNativeEvidence => ({
      availability: () => ({ status: 'configured', version: 2 }),
      inspectReadiness: async () => ({ cwd: workspace, idle: true, pendingInputs: 0, pendingInteractions: 0, activeChildren: 0 }),
      captureValidity: () => ({ epoch }) as never,
      isCurrent: token => (token as unknown as { epoch: number }).epoch === epoch,
      prepareInput: async parts => {
        const text = (parts[0] as { text: string }).text;
        return parseAgentPreparedTextInput(serializeAgentPreparedTextInput({ version: 2, providerId, nativeSessionId, inputId: `${nativeSessionId}-U-${++preparations}`, cwd: workspace,
          authority: { kind: 'trusted-service', authorityId: 'e2e', namespaceId: 'owned' }, parts: [{ type: 'text', text }],
          content: { encoding: 'utf-8', bytes: Buffer.byteLength(text), sha256: sha256(text) }, selections: { model: 'scripted/model' } }));
      },
      dispatchInput: async witness => {
        const text = witness.parts[0].text;
        sent.push(text); epoch += 1;
        const steps = options.turns?.(text);
        if (steps) { void playTurn(text, steps); return { disposition: 'started' }; }
        write('user', text);
        if (options.stream) writeStreamed(answer(text)); else write('assistant', answer(text));
        return { disposition: 'started' };
      },
      inspectInput: async witness => ({ status: 'materialized', execution: { disposition: 'started', nativeExecutionId: `${witness.inputId}-R` }, proof: { version: 2, providerId, nativeSessionId,
        inputId: witness.inputId, nativeInputId: witness.inputId, cwd: workspace, authority: witness.authority, witnessSha256: sha256(serializeAgentPreparedTextInput(witness)),
        contentSha256: witness.content.sha256, nativeSelectionsSha256: sha256(JSON.stringify(witness.selections)) } }),
    });
    /** Only the count of background work: this evidence takes no input, so succession never uses it. */
    const backgroundCount = (): AgentSessionNativeEvidence => {
      const unsupported = (): never => { throw new Error('The scripted session only counts its background work.'); };
      return { availability: () => ({ status: 'unavailable', code: 'native_evidence_unsupported', reason: 'The scripted session only counts its background work.' }),
        inspectReadiness: async () => ({ cwd: options.cwd ?? '', idle: status === 'idle', pendingInputs: 0, pendingInteractions: 0, activeChildren: Math.max(backgroundTasks, runningBackground(nativeSessionId)) }),
        prepareInput: async () => unsupported(), dispatchInput: async () => unsupported(), inspectInput: async () => unsupported(), captureValidity: unsupported, isCurrent: () => false };
    };
    const disposeBase = base.dispose.bind(base);
    const session = Object.assign(base, {
      title: saved.title, sent, write, joined, isRunning: () => status === 'running', runtimeInfo: async () => runtimeInfo(),
      /** The Controller lets the runtime go; `releases(id)` counts it. */
      dispose: async () => { released.set(nativeSessionId, (released.get(nativeSessionId) ?? 0) + 1); await disposeBase(); },
      ...(options.goals ? {
        capabilities: { ...base.capabilities, commands: true },
        listCommands: async () => [{ id: 'goal', name: 'goal', description: 'Set a goal, or pause, resume or clear it', kind: 'command' as const, inputHint: 'Objective, or pause, resume, clear' }],
        executeCommand: async (id: string, args: string) => {
          const text = args.trim(), current = goals.get(nativeSessionId);
          if (id !== 'goal') throw new Error(`No scripted command ${id}.`);
          if (text === 'clear') reportGoal(undefined);
          else if ((text === 'pause' || text === 'resume') && current) reportGoal({ ...current, status: text === 'pause' ? 'paused' : 'active', updatedAt: Date.now() });
          else if (text && text !== 'pause' && text !== 'resume') reportGoal({ objective: text, status: 'active', iterations: 0, startedAt: Date.now(), updatedAt: Date.now() });
          return {};
        },
        /** A bot's goal tool, as Codex takes it with an automatic origin: the same goal, set without the person's command. */
        setGoal: async (request: AgentGoalRequest) => {
          const current = goals.get(nativeSessionId);
          if (request.kind === 'clear') reportGoal(undefined);
          else if (request.kind === 'set') reportGoal({ objective: request.objective, status: 'active', iterations: 0, ...(request.tokenBudget !== undefined ? { tokenBudget: request.tokenBudget } : {}), startedAt: Date.now(), updatedAt: Date.now() });
          else if (current) reportGoal({ ...current, status: request.kind === 'pause' ? 'paused' : 'active', updatedAt: Date.now() });
        },
      } : {}),
      ...(options.succession ? { nativeEvidence: evidence(options.succession.workspace) } : options.background ? { nativeEvidence: backgroundCount() } : {}),
      sendMessage: (async (text: string, sendOptions?: AgentMessageOptions) => {
        await held;
        const refusal = options.rejectInput?.(text);
        if (refusal) throw new AgentOperationRejectedError('input_rejected', refusal);
        const accept = (disposition: 'started' | 'handled') => { try { sendOptions?.onAcceptance?.({ disposition }); } catch { /* Observers cannot fail the session. */ } };
        sent.push(text);
        // As Claude Code and Codex say: input folded into the running turn is handled by it; any other starts a turn.
        if (options.steer && status === 'running') { steered.push(text); joined.push(text); steerArrived?.(); accept('handled'); return; }
        accept('started');
        take(text);
      }) as unknown as ScriptedSession['sendMessage'],
      /** Stops the running turn, as Claude Code's interrupt does (`steer` sessions): it ends canceled at once. */
      ...(options.steer ? { cancel: async () => { if (status !== 'running') return; stopRequested = true; stopWait?.(); steerArrived?.(); } } : {}),
      /** The page's answer to a scripted approval resolves it and the turn goes on. */
      respondToInteraction: (async (requestId: string, response: AgentInteractionResponse) => {
        const resolve = pendingApprovals.get(requestId);
        if (!resolve) throw new Error(`No pending scripted interaction ${requestId}.`);
        pendingApprovals.delete(requestId);
        resolve(response);
      }) as ScriptedSession['respondToInteraction'],
    });
    if (options.steer) Object.assign(session, { capabilities: { ...session.capabilities, steer: true, cancel: true } });
    if (options.tools) (session as ScriptedSession & { updateToolNamespaces?(namespaces: readonly { tools: readonly AgentSessionTool[] }[]): Promise<void> }).updateToolNamespaces = async namespaces => {
      given.set(nativeSessionId, { ...given.get(nativeSessionId), tools: namespaces.flatMap(namespace => namespace.tools) });
    };
    live.set(nativeSessionId, session);
    return session;
  };

  const adapter: AgentProviderAdapter = {
    descriptor: { providerId, displayName: options.displayName ?? 'Scripted', ...(options.resumeDeadlineMs ? { behaviour: { ...UNDECLARED_PROVIDER_BEHAVIOUR, resume: { ...UNDECLARED_PROVIDER_BEHAVIOUR.resume, deadlineMs: options.resumeDeadlineMs } } } : {}), ...(options.readOnly ? { sessionAccess: { readOnly: true as const } } : {}), ...(options.nativeGoals ? { sessionGoals: { native: true as const, origins: ['user', 'automatic'] as const } } : {}), ...(options.tools ? { sessionExtensions: { instructions: true, tools: true, toolNamespaces: 'live' as const } } : options.succession ? { sessionExtensions: { instructions: true, tools: true } } : {}) },
    journal: { itemIdentity: 1 as const },
    // Follows a session's history as it grows without opening it, with the item identities a reopen gives (the transcript watcher).
    // The cursor is the number of rows read; with neither a cursor nor `fromStart` the follow starts at the end.
    ...(options.nativeTimeline ? { followNativeTimeline: async (nativeSessionId: string, read: { cursor?: string; fromStart?: true } = {}) => {
      const saved = known.get(nativeSessionId);
      if (!saved) throw new AgentRuntimeError('native_session_unavailable', `No scripted session ${nativeSessionId}.`);
      const start = read.cursor !== undefined ? Number(read.cursor) : read.fromStart ? 0 : saved.history.length;
      if (!Number.isSafeInteger(start) || start > saved.history.length) return { observations: [], cursor: String(saved.history.length), reset: true as const };
      const observations = saved.history.slice(start).flatMap((entry, at) => unwritten.has(entry) ? [] : [observation(nativeSessionId, entry, start + at + 1, 'history')]);
      return { observations, cursor: String(saved.history.length) };
    } } : {}),
    ...(options.succession ? { readSessionHistory: async () => ({ entries: [] }), nativeEvidence: {
      availability: () => ({ status: 'configured' as const, version: 2 as const }),
      createEmpty: async () => {
        await options.succession!.beforeCreate?.();
        const id = `${providerId}-successor-${++created}`;
        known.set(id, { title: 'Successor', history: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), diverged: false });
        return { status: 'created' as const, handle: { providerId, sessionId: id, opaque: `scripted-${id}` } };
      },
    } } : {}),
    async createSession() { throw new Error('The Host supplies directory sessions.'); },
    async resumeSession() { throw new Error('The Host supplies directory sessions.'); },
  };
  const directory: AgentHostDirectory = {
    providerId,
    list: async () => [...known].map(([nativeSessionId, saved]) => ({ nativeSessionId, providerId, title: saved.title, createdAt: saved.createdAt, updatedAt: saved.updatedAt, state: options.catalogState ?? 'idle' as const, ...(options.cwd ? { workspace: options.cwd } : {}) })),
    workspaces: async () => options.workspaceRoot ? [{ id: 'root', name: 'Projects', path: options.workspaceRoot }] : [],
    // As Claude Code's catalog does, the working directory of a session it does not hold open is read from what it saved.
    sessionWorkspace: async nativeSessionId => startedIn.get(nativeSessionId) ?? options.succession?.workspace ?? options.workspaceRoot ?? options.cwd,
    create: async config => { const id = `${providerId}-new-${++created}`; startedIn.set(id, config.cwd); createdWith.set(id, config.model); give(id, config); known.set(id, { title: 'New session', history: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), diverged: false }); return id; },
    canReleaseSession: () => true,
    // The stand-in ends the stub process its scripted runtime reports, as a provider ends the process it started.
    ...(options.nativeProcess ? { endNativeProcess: async (nativeSessionId: string, graceMs: number) => {
      const pid = options.nativeProcess!(nativeSessionId)?.pid;
      const alive = () => { try { process.kill(pid!, 0); return true; } catch { return false; } };
      if (pid === undefined || !alive()) return 'exited' as const;
      for (const [signal, outcome] of [['SIGTERM', 'terminated'], ['SIGKILL', 'killed']] as const) {
        try { process.kill(pid, signal); } catch { return outcome; }
        const until = Date.now() + graceMs;
        while (alive() && Date.now() < until) await new Promise(done => setTimeout(done, 25));
        if (!alive()) return outcome;
      }
      throw new Error('The process did not end.');
    } } : {}),
    ...(options.nativeProcess ? { incidentFacts: async (nativeSessionId: string) => { const process = options.nativeProcess!(nativeSessionId); return { ...(process ? { nativeProcess: { ...process, children: [] } } : {}), otherWriters: [] }; } } : {}),
    // A session's workspace is on record without opening it, as a real provider keeps it.
    ...((options.workspaceRoot || options.cwd) && !options.succession ? { sessionWorkspace: async (nativeSessionId: string) => startedIn.get(nativeSessionId) ?? options.workspaceRoot ?? options.cwd! } : {}),
    ...(options.succession ? { sessionWorkspace: async () => options.succession!.workspace, supportsSourceReferences: true, supportsBoundedSourceCreate: async () => true,
      sourceReferences: async () => [], setSourceBindingReader: () => {} } : {}),
    // A session that something else wrote to continues from its own last message; the Controller releases it and reads it again.
    divergedAt: (nativeSessionId: string) => known.get(nativeSessionId)?.diverged ? 1 : undefined,
    checkDivergence: async (nativeSessionId: string) => known.get(nativeSessionId)?.diverged ?? false,
    setSessionHandoffHandler(handler: (nativeSessionId: string, next: NativeOwnerIdentity) => Promise<void>) { handoff = handler; },
    async open(nativeSessionId, openOptions) {
      const owner = owners.get(nativeSessionId);
      if (owner) {
        if (openOptions?.takeOver === undefined) throw new NativeSessionOwnerError('native_session_owned', 'A terminal holds this session.', owner);
        if (openOptions.takeOver !== owner.generation) throw new NativeSessionOwnerError('native_owner_changed', 'The owner changed.', owner);
        owners.delete(nativeSessionId);
      }
      give(nativeSessionId, openOptions?.extensions);
      opened.set(nativeSessionId, (opened.get(nativeSessionId) ?? 0) + 1);
      const failure = failing.get(nativeSessionId);
      if (failure) throw new AgentRuntimeError(failure, `The scripted session ${nativeSessionId} does not open.`);
      if (resumeDelayMs > 0) {
        const resumed = new Promise<void>(resolve => { const timer = setTimeout(resolve, resumeDelayMs); timer.unref?.(); });
        resuming.add(resumed);
        try { await resumed; } finally { resuming.delete(resumed); }
      }
      return open(nativeSessionId);
    },
    ...(options.children ? { async openChild(parentNativeSessionId: string, nativeSessionId: string) {
      if (!childrenOf.get(parentNativeSessionId)?.some(child => child.id === nativeSessionId)) throw new AgentRuntimeError('native_session_unavailable', `${nativeSessionId} is no child of ${parentNativeSessionId}.`);
      return open(nativeSessionId);
    } } : {}),
    async close() { await Promise.all([...live.values()].map(session => session.dispose())); },
  } as AgentHostDirectory;
  const registration: AgentHostProviderRegistration = { adapter, directory };
  return {
    registration, providerId,
    /** The running session of this provider, once something has opened it. */
    session: (nativeSessionId: string) => live.get(nativeSessionId),
    known: () => [...known.keys()],
    /** The rows of a session's native history now, its replies included. */
    history: (nativeSessionId: string) => [...(known.get(nativeSessionId)?.history ?? [])].flatMap(entry => 'role' in entry && !unwritten.has(entry) ? [entry] : []),
    /** The instructions and tools the Controller gave a session, once it opened or was created with them. */
    given: (nativeSessionId: string) => given.get(nativeSessionId),
    /** The model a session the Controller created was created with; undefined for none, or a session it did not create. */
    createdModel: (nativeSessionId: string) => createdWith.get(nativeSessionId),
    /** Calls one of a session's tools as its model would, and reads the answer. */
    async useTool(nativeSessionId: string, name: string, args: Record<string, unknown>): Promise<unknown> {
      const tool = given.get(nativeSessionId)?.tools.find(item => item.name === name);
      if (!tool) throw new Error(`Session ${nativeSessionId} has no tool ${name}.`);
      return JSON.parse(await tool.execute(args) as string);
    },
    /** What the session's CLI does to its goal by itself: it checks the condition, finds it met, or stops. `null` takes the goal away. */
    goal(nativeSessionId: string, patch: Partial<AgentSessionGoal> | null) {
      const report = goalReporters.get(nativeSessionId), current = goals.get(nativeSessionId);
      if (!report) throw new Error(`Session ${nativeSessionId} is not open.`);
      if (patch === null) report(undefined);
      else if (current || patch.objective) report({ ...current, ...patch, updatedAt: Date.now() } as AgentSessionGoal);
      else throw new Error(`Session ${nativeSessionId} has no goal to change.`);
    },
    /**
     * A session starts a native subagent, as Claude Code's Task tool does: it is in the session's runtime info from now on, and an open session reports
     * the change at once. Needs `children` (an empty record will do), which gives the Host a way to open a child.
     */
    startChild(parentNativeSessionId: string, child: { id: string; title: string }) {
      if (!options.children) throw new Error('The scripted provider takes children only with the children option.');
      knowChild(child);
      childrenOf.set(parentNativeSessionId, [...childrenOf.get(parentNativeSessionId) ?? [], child]);
      runtimeReporters.get(parentNativeSessionId)?.();
    },
    /** A session starts a background task, as a CLI's background command starts: its runtime info lists it running, and an open session reports it at once. */
    startBackground,
    /** A session's background task ends: its runtime info says how, and its running count falls (with `background`). */
    endBackground(nativeSessionId: string, id: string, status: Exclude<AgentBackgroundTask['status'], 'running'> = 'completed') {
      const task = backgroundOf.get(nativeSessionId)?.find(item => item.id === id);
      if (!task) throw new Error(`Session ${nativeSessionId} has no background task ${id}.`);
      task.status = status; task.endedAt = new Date().toISOString();
      runtimeReporters.get(nativeSessionId)?.();
    },
    /** The working directory the page chose for a session it created, by native session id. */
    startedIn: (nativeSessionId: string) => startedIn.get(nativeSessionId),
    /** The Host loses the session, as a deleted or never saved native session is lost: the directory no longer lists it and opening it is refused. */
    forget(nativeSessionId: string) { known.delete(nativeSessionId); },
    /** Rows a terminal appends to the native history while the Controller's session does not see them; the provider reports the divergence. */
    terminalWrite(nativeSessionId: string, ...rows: HistoryEntry[]) {
      const saved = known.get(nativeSessionId);
      if (!saved) throw new Error(`No scripted session ${nativeSessionId}.`);
      saved.history.push(...rows); saved.updatedAt = new Date().toISOString(); saved.diverged = true;
    },
    /** A terminal takes the session: the Controller records the owner and lets the session go. */
    /** The owner's generation is a UUID, as the Controller's own owner records are: the Relay and the take-over request accept no other shape. */
    async terminalTakes(nativeSessionId: string, generation: string = randomUUID()) {
      const owner: NativeOwnerIdentity = { kind: 'native_cli', generation };
      owners.set(nativeSessionId, owner);
      await handoff!(nativeSessionId, owner);
    },
    /**
     * The session's CLI outlives the Controller that started it, as one a killed Controller leaves does: until `cliOutsideEnds`, it holds the session and
     * every open without a take-over is refused as owned by another native client. Nobody is told; the next open finds it.
     */
    cliOutlivesController(nativeSessionId: string, generation: string = randomUUID()) { owners.set(nativeSessionId, { kind: 'native_cli', generation }); },
    /** The CLI that held the session ends by itself; the next open succeeds. */
    cliOutsideEnds(nativeSessionId: string) { owners.delete(nativeSessionId); },
    /**
     * The session's CLI is killed with its Controller, as a Controller's process group takes it: the turn it ran ends without a word, and the reply it
     * was streaming never reaches the native history, as Claude Code writes a message to its transcript only once it is complete.
     */
    cliKilled(nativeSessionId: string) {
      const kill = kills.get(nativeSessionId);
      if (!kill) throw new Error(`Session ${nativeSessionId} is not open.`);
      kill();
    },
    /** A session whose history is a copy of another's, as `claude --fork-session` in a terminal makes one. */
    fork(sourceId: string, nativeSessionId: string, title: string) {
      const source = known.get(sourceId);
      if (!source) throw new Error(`No scripted session ${sourceId}.`);
      known.set(nativeSessionId, { title, history: [...source.history], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), diverged: false });
    },
    /** What the native history holds now; the next reopen reads this. */
    replaceHistory(nativeSessionId: string, history: HistoryEntry[]) {
      const saved = known.get(nativeSessionId);
      if (!saved) throw new Error(`No scripted session ${nativeSessionId}.`);
      saved.history = [...history]; saved.updatedAt = new Date().toISOString();
    },
    /** Makes every later open of a session take `ms`, as a cold native resume does; 0 makes it instant again. */
    slowResume(ms: number) { resumeDelayMs = ms; },
    /** Resolves once every slow resume running now has ended, those the Controller already gave up included. */
    resumesEnded: async () => { await Promise.all([...resuming]); },
    /** Makes every later open of the session fail with the runtime error `code`; no code lets it open again. */
    failOpens(nativeSessionId: string, code?: AgentRuntimeErrorCode) { if (code) failing.set(nativeSessionId, code); else failing.delete(nativeSessionId); },
    /** How many times the Controller opened the session (a resume of its native session). */
    opens: (nativeSessionId: string) => opened.get(nativeSessionId) ?? 0,
    /** How many times the Controller let the session's runtime go. */
    releases: (nativeSessionId: string) => released.get(nativeSessionId) ?? 0,
    /** Holds every send before the provider echoes it; the returned function lets them through. */
    hold(): () => void {
      let release!: () => void;
      held = new Promise<void>(resolve => { release = resolve; });
      return () => { release(); held = undefined; };
    },
  };
}
