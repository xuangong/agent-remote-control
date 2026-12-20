/**
 * What started a bot's turn, and what the turn cost (bots design 7). The Controller sees every input a session takes: the person's
 * own words, or input the Relay framed for it. The latest one is the cause of the session's turn; a bot's tool calls carry it, so the
 * Relay finds the turn's chain, and the turn's usage is counted in that chain when the turn ends.
 */
import { createHash } from 'node:crypto';
import { CHAIN_APPROVAL_POLICY, isChainApprovalPolicy, SUB_SESSION_APPROVAL_POLICY, nativeSessionRefKey, parseTaskInputs, splitCutReply, type AgentInteractionRequest, type AgentInteractionResponse, type NativeSessionRef, type TaskGoalReport, type TurnCause, type TurnUsage } from '@orchardworks/agent-remote-protocol';
import { AgentOperationRefusedError, type AgentInputPart, type AgentMessageOptions, type AgentSession, type AgentSessionGoal, type ProviderStreamItem } from '@orchardworks/agent-provider-sdk';
import { accountUsage, type SessionUsage, type UsageParts } from '../session-usage.js';
import { worktreeAllows } from './worktree-defaults.js';
import { watchBackground, type BackgroundWatch, type BackgroundWatchPorts } from './background-watch.js';
import { FirstWordClock } from './first-word.js';

const fail = (message: string): never => { throw new Error(message); };

export interface NativeTurn { id: string; previous?: { tokens: number; parts: UsageParts }; session?: string; cumulative?: { tokens: number; parts: UsageParts } }
/** An ended turn: what started it, how it ended (finished unless it failed or was canceled), what it cost, and the last text the session wrote in it. */
export interface TurnReport { native?: NativeTurn; cause: TurnCause; tokens: number; costUsd?: number; usage?: TurnUsage; finalText?: string; outcome?: 'finished' | 'failed' | 'interrupted';
  /** The initiating routine input echoed by the native turn that ended, independent of subsequent steering. */
  routineEnd?: { inputId: string; turnId: string; endedAt: number };
  resultTurn?: { results: { taskId: string; bodyHash: string }[]; completedTools: string[]; reply: string };
  /** Tool calls the turn made. */ tools?: number;
  /** A finished turn the person's message started: how long they waited for its first visible text (`first-word.ts`). */ firstReplyMs?: number;
  /** Where the CLI's own goal stands at the end of the turn, when it keeps one. */ goal?: TaskGoalReport;
  /** Background work the agent still counts at the end of a finished turn (coordination gaps design 5). */ background?: number }

/** The cause of each session's latest input, by native session. */
export class TurnCauses {
  private readonly causes = new Map<string, TurnCause>();
  of(ref: NativeSessionRef): TurnCause | undefined { return this.causes.get(nativeSessionRefKey(ref)); }
  set(ref: NativeSessionRef, cause: TurnCause): void { this.causes.set(nativeSessionRefKey(ref), cause); }
}

/**
 * The person's standing approvals of a chain, as this session's Controller applies them (bots plan 9d). The person decides: they chose
 * "for this chain in this folder" on one request, and `allow` applies that same decision to the next request of any kind in the
 * same folder from the same chain. Nothing else is ever answered here.
 */
export interface ChainApprovals {
  /** The session is a bot's, so the choice is offered on its native tool approvals. */
  offered(): boolean;
  /** The session is a sub-session's: the choice is offered as the sub-session's, which the Relay keeps across its chains. */
  subSession(): boolean;
  /** The worktree of a worktree sub-session: what it may do there is answered without asking (worktree-defaults.ts). */
  worktree(): string | undefined;
  /** Whether a standing approval of the turn's chain covers tool use in this folder; counts the use. */
  covers(cwd: string): Promise<boolean>;
  /** Records the person's choice for the turn's chain; a choice that cannot hold throws `ChainChoiceRefused`. */
  grant(cwd: string): Promise<void>;
  /** A choice was refused: noted on this Host (code, cause and whether a chain was found; never content). */
  refused(refusal: ChainChoiceRefused): void;
  /** Answers the pending request with the person's recorded decision: allow once. */
  allow(requestId: string): Promise<void>;
}
/** Why the person's choice for the chain could not be recorded: a code, and a reason that is safe to show them. */
export class ChainChoiceRefused extends Error {
  constructor(readonly code: string, reason: string) { super(reason); this.name = 'ChainChoiceRefused'; }
}
type ToolApproval = Extract<AgentInteractionRequest, { kind: 'tool_approval' }>;
const ALLOW_ONCE: AgentInteractionResponse = { kind: 'tool_approval', decision: 'allow', scope: 'once' };
const chainChoice = (request: ToolApproval, subSession: boolean): ToolApproval => ({ ...request, allowScopes: request.allowScopes.includes('policy') ? request.allowScopes : [...request.allowScopes, 'policy'],
  policies: [...request.policies ?? [], subSession
    ? { policyId: SUB_SESSION_APPROVAL_POLICY, description: 'Allow every tool use in this folder for this sub-session until it ends, and for every bot of this chain.' }
    : { policyId: CHAIN_APPROVAL_POLICY, description: 'Allow every tool use in this folder for every bot of this chain, until the chain ends.' }] });
/** A request that can be allowed once without the person: by a standing approval, or by a worktree sub-session's defaults. */
const allowable = (request: AgentInteractionRequest): request is ToolApproval => request.kind === 'tool_approval' && request.allowedDecisions.includes('allow') && request.allowScopes.includes('once');
/** A request the chain choice can be made on: allow once is a decision it offers. */
const chainable = (request: AgentInteractionRequest): request is ToolApproval => allowable(request) && !request.policies?.some(policy => isChainApprovalPolicy(policy.policyId));

/**
 * The cause an input gives its turn: framed input is the Relay's, anything else the person's, named by its message. A framed input
 * that is exactly one message from another bot, and not the final answer of a turn, also names that message: the turn's final text answers it
 * (bots design 3.3). Standing instructions are not messages; anything else beside the message means the turn answers none. Input that
 * is only what the person asked from another conversation (an answer session's) makes the turn's final text the answer to them.
 */
export function inputCause(item: { text: string; messageId?: string; clientMessageId?: string }): TurnCause {
  // A cut reply's note the Controller added (`cut-reply.ts`) is not what the sender wrote.
  const inputs = parseTaskInputs(splitCutReply(item.text).text.trim());
  if (inputs) {
    const messages = inputs.filter(input => input.kind !== 'standing' && input.kind !== 'work_log'), only = messages.length === 1 ? messages[0] : undefined;
    if (messages.length > 0 && messages.every(input => input.kind === 'ask')) return { kind: 'framed', asked: true };
    return only?.kind === 'assistant' && !only.final ? { kind: 'framed', answers: only.messageId } : { kind: 'framed' };
  }
  return { kind: 'person', messageId: item.messageId ?? item.clientMessageId ?? createHash('sha256').update(item.text).digest('hex').slice(0, 64) };
}

/** The calls a sub-session makes to report to its bot are not work. */
const REPORT_TOOL = /(^|[_.:\-/])(communicate_update|update_goal)$/;
/** What the Relay mirrors of a goal the CLI keeps itself: where it stands, none of what the person may do to it. */
const goalReport = (goal: AgentSessionGoal): TaskGoalReport => ({ status: goal.status, ...(goal.iterations !== undefined ? { iterations: goal.iterations } : {}), ...(goal.tokensUsed !== undefined ? { tokensUsed: goal.tokensUsed } : {}),
  ...(goal.tokenBudget !== undefined && goal.tokenBudget >= 1 ? { tokenBudget: goal.tokenBudget } : {}), ...(goal.lastReason ? { lastReason: goal.lastReason.slice(0, 1024) } : {}) });

/** How long the person's message waits for an automatic turn it stopped to end (C42) before it goes anyway. */
export const YIELD_DEADLINE_MS = 5_000;

/** What the person wrote into the session: their words and the id of the message. */
export interface PersonInput { messageId: string; text: string }

/** Passes a session's stream through, noting the cause of each input, reporting each ended turn with its usage, and each input the person typed. */
export function watchChainTurns(session: AgentSession, ref: NativeSessionRef, causes: TurnCauses, report: (turn: TurnReport, native?: NativeTurn) => void, written: (input: PersonInput) => void = () => {}, approvals?: ChainApprovals, limited: (resetsAt?: number) => void = () => {},
  background?: { prioritizeInput?: boolean; ended(kind: 'quiet' | 'expired'): void; /** A turn started. */ started?(): void; /** The reply the turn writes now reads `words` so far. */ replying?(words: string): void;
    ports?: Pick<BackgroundWatchPorts, 'now' | 'setTimeout' | 'clearTimeout'> }): AgentSession {
  const usage: SessionUsage = { tokens: 0 };
  let previous: NativeTurn['cumulative'];
  // Whether input reached the session since the last turn ended: a turn without it is one the agent started itself (a background task woke it), which
  // answers no one's message again. A watch runs after a finished turn that left background work running, until a turn starts.
  let routineInput: { inputId: string; turnId: string } | undefined;
  let input = false, watch: BackgroundWatch | undefined;
  // Whether a turn runs now, and who waits for it to end: the person's message makes an automatic turn yield (C42).
  let turnRunning = false, turnEnded: Array<() => void> = [];
  const endTurn = () => { turnRunning = false; const waiting = turnEnded; turnEnded = []; for (const resolve of waiting) resolve(); };
  const causeOfTurn = (): TurnCause | undefined => { const cause = causes.of(ref); return input || cause?.kind !== 'framed' ? cause : { kind: 'framed' }; };
  const pending = async () => (await session.nativeEvidence?.inspectReadiness())?.activeChildren;
  let counted = { tokens: 0, costUsd: 0 }, countedParts: UsageParts = {}, reportedLimit: string | undefined;
  // The bot's last run of assistant text in the turn: a tool call or another message starts a new run.
  // The tool calls of the turn (one count for each call, whatever its status changes), apart from the reports a sub-session makes to its bot.
  let calls = new Set<string>();
  const results = new Map<string, string>(), completedTools = new Set<string>();
  const resetResults = () => { results.clear(); completedTools.clear(); };
  let final = '', writing = false, writingId: string | undefined, directory: string | undefined;
  const firstWord = new FirstWordClock();
  // The requests a chain choice was added to, as the adapter reported them: the choice itself is never sent to the adapter.
  const offered = new Map<string, ToolApproval>();
  const folder = async (): Promise<string | undefined> => directory ??= (await session.runtimeInfo().catch(() => undefined))?.cwd;
  async function* observe(): AsyncGenerator<ProviderStreamItem> {
    const source = session.observe()[Symbol.asyncIterator]();
    try {
      for (;;) {
        const result = await source.next();
        if (result.done) return;
        let item = result.value, autoAnswer: (() => void) | undefined;
        if (item.type === 'observation' && item.delivery !== 'history') {
          const event = item.event;
          if (event.type === 'runtime_updated' && event.runtimeInfo.cwd) directory = event.runtimeInfo.cwd;
          // The provider's own usage window: told once per window, so unattended work of this provider waits for it.
          if (event.type === 'runtime_updated') {
            const limit = event.runtimeInfo.usageLimit, key = limit ? String(limit.resetsAt ?? 'none') : undefined;
            if (key !== reportedLimit) { reportedLimit = key; if (limit) limited(limit.resetsAt); }
          }
          if ((event.type === 'interaction_resolved' || event.type === 'interaction_invalidated')) offered.delete(event.requestId);
          const worktree = event.type === 'interaction_requested' && allowable(event.request) ? approvals?.worktree() : undefined;
          if (event.type === 'interaction_requested' && worktree && allowable(event.request)) {
            const request = event.request, cwd = await folder();
            // A worktree sub-session's own work in its worktree is answered at once, before any standing approval is asked for.
            if (cwd && worktreeAllows(request, worktree, cwd)) autoAnswer = () => { void approvals!.allow(request.requestId).catch(() => undefined); };
          }
          if (!autoAnswer && event.type === 'interaction_requested' && approvals?.offered() && chainable(event.request)) {
            const request = event.request, cwd = await folder();
            if (cwd) {
              offered.set(request.requestId, request);
              item = { ...item, event: { ...event, request: chainChoice(request, approvals.subSession()) } };
              // After the request is delivered to the session's state, a standing approval of the chain answers it like the person would.
              autoAnswer = () => { void approvals.covers(cwd).then(covered => covered ? approvals.allow(request.requestId) : undefined).catch(() => undefined); };
            }
          }
          if (event.type === 'turn_started' && routineInput && event.turnId !== routineInput.turnId) routineInput = undefined;
          if (event.type === 'turn_started') { turnRunning = true; watch?.stop(); watch = undefined; background?.started?.(); }
          if (event.type === 'turn_completed' || event.type === 'turn_failed' || event.type === 'turn_canceled') endTurn();
          // An occupancy reminder does not change who started the turn or reset the person's latency clock.
          if (event.type === 'timeline' && event.item.type === 'user_message' && !event.item.withdrawn && event.item.text.trim()
            && !parseTaskInputs(event.item.text.trim())?.every(input => input.kind === 'busy')) {
            const frames = parseTaskInputs(event.item.text.trim());
            // The latest input owns subsequent tool calls. Only the first input can own this native turn's receipt.
            // A steer must identify the very same turn. A second routine could have its own delivery to settle.
            if (!input) {
              routineInput = ref.providerId === 'codex' && event.provider === ref.providerId && event.turnId && event.item.clientMessageId &&
                frames?.length === 1 && frames[0]?.kind === 'routine' ? { inputId: event.item.clientMessageId, turnId: event.turnId } : undefined;
            } else if (routineInput && (event.provider !== ref.providerId || event.turnId !== routineInput.turnId ||
                frames?.some(frame => frame.kind === 'routine') && event.item.clientMessageId !== routineInput.inputId)) routineInput = undefined;
            input = true;
            const cause = inputCause(event.item);
            if (cause.kind === 'person') resetResults();
            else for (const frame of parseTaskInputs(event.item.text.trim()) ?? []) {
              if ((frame.kind === 'done' || frame.kind === 'failed' || frame.kind === 'interrupted') && results.size < 16)
                results.set(frame.taskId, createHash('sha256').update(frame.body).digest('hex'));
            }
            causes.set(ref, cause); final = ''; writing = false;
            if (cause.kind === 'person') { written({ messageId: cause.messageId, text: splitCutReply(event.item.text).text.trim() }); firstWord.personWrote(item.occurredAt); }
          }
          if (event.type === 'timeline' && event.item.type === 'assistant_message') {
            firstWord.wrote(item.occurredAt, event.item.text);
            if (!writing || event.item.messageId !== undefined && writingId !== undefined && event.item.messageId !== writingId) final = '';
            final += event.item.text; writing = true; writingId = event.item.messageId;
            background?.replying?.(final);
          } else if (event.type === 'timeline' && event.item.type !== 'reasoning' && event.item.type !== 'user_message') writing = false;
          if (event.type === 'timeline' && event.item.type === 'tool_call' && !REPORT_TOOL.test(event.item.name)) calls.add(event.item.callId);
          if (results.size && event.type === 'timeline' && event.item.type === 'tool_call' && event.item.status === 'completed' && event.item.name && completedTools.size < 16)
            completedTools.add(event.item.name.slice(0, 256));
          if (event.type === 'usage_updated') accountUsage(usage, event.usage, false);
          if (event.type === 'turn_completed' || event.type === 'turn_failed' || event.type === 'turn_canceled') {
            const terminal = routineInput && event.turnId === routineInput.turnId && event.provider === ref.providerId
              ? { routineEnd: { ...routineInput, endedAt: item.occurredAt } } : {};
            routineInput = undefined;
            if (event.type === 'turn_completed' && event.usage) accountUsage(usage, event.usage, true);
            const cause = causeOfTurn(), tokens = usage.tokens - counted.tokens, cost = (usage.costUsd ?? 0) - counted.costUsd;
            const parts = Object.fromEntries((['input', 'cachedInput', 'cacheCreation', 'output'] as const).flatMap(key => usage.parts?.[key] !== undefined ? [[key, usage.parts[key]! - (countedParts[key] ?? 0)]] : []));
            countedParts = { ...usage.parts };
            counted = { tokens: usage.tokens, costUsd: usage.costUsd ?? 0 };
            const native = event.turnId ? { id: event.turnId, ...(previous ? { previous } : {}), session: ref.nativeSessionId, ...(usage.last?.scope === 'session'
              ? { cumulative: { tokens: usage.last.tokens, parts: { ...usage.lastParts?.parts } } } : {}) } : undefined;
            previous = native?.cumulative;
            if (event.type === 'turn_failed' || event.type === 'turn_canceled') {
              const text = (event.type === 'turn_failed' ? final.trim() || event.error : final.trim() || event.reason).trim();
              resetResults();
              final = ''; writing = false; firstWord.take();
              const tools = calls.size; calls = new Set(); input = false;
              const model = cause && tokens ? (await session.runtimeInfo().catch(() => undefined))?.model : undefined;
              if (cause) await report({ ...terminal, cause, tokens, tools, ...(Object.keys(parts).length || model ? { usage: { ...(model ? { model } : {}), ...parts } } : {}), outcome: event.type === 'turn_failed' ? 'failed' : 'interrupted', ...(text ? { finalText: text } : {}) }, native);
              yield item;
              continue;
            }
            const info = cause ? await session.runtimeInfo().catch(() => undefined) : undefined, model = info?.model, goal = info?.goal ? goalReport(info.goal) : undefined;
            const tools = calls.size; calls = new Set();
            const finalText = final.trim(), waited = firstWord.take(), firstReplyMs = cause?.kind === 'person' ? waited : undefined;
            final = ''; writing = false; input = false;
            const left = cause && background ? await pending().catch(() => undefined) : undefined;
            const resultTurn = results.size && !left ? { results: [...results].map(([taskId, bodyHash]) => ({ taskId, bodyHash })), completedTools: [...completedTools], reply: finalText.slice(-600) } : undefined;
            resetResults();
            if (cause) await report({ ...terminal, cause, tokens, tools, ...(resultTurn ? { resultTurn } : {}), ...(firstReplyMs !== undefined ? { firstReplyMs } : {}),...(cost > 0 ? { costUsd: cost } : {}), ...(Object.keys(parts).length || model ? { usage: { ...(model ? { model } : {}), ...parts } } : {}), ...(finalText ? { finalText } : {}), ...(goal ? { goal } : {}), ...(left ? { background: left } : {}) }, native);
            if (left && background) {
              watch?.stop();
              watch = watchBackground({ pending, ended: kind => { watch = undefined; background.ended(kind); }, now: () => Date.now(), setTimeout: (run, ms) => { const handle = setTimeout(run, ms); handle.unref?.(); return handle; },
                clearTimeout: handle => clearTimeout(handle as ReturnType<typeof setTimeout>), ...background.ports });
            }
          }
        }
        yield item;
        autoAnswer?.();
      }
    } finally { watch?.stop(); await source.return?.(); }
  }
  /**
   * C42: the person's message never waits behind an automatic turn (one framed input started, or the agent started itself, such as a bot's turn after a
   * Controller restart). The turn is stopped first and the message starts a turn of its own; what the stopped turn did stays in the conversation. The
   * person's own turn, input queued for the next turn, a session that cannot stop a turn and framed input change nothing.
   */
  const yieldFor = async (text: string, options: AgentMessageOptions | undefined): Promise<void> => {
    // After a tool starts the outcome may be uncertain. Let native steering or queuing preserve it.
    if (background?.prioritizeInput && calls.size) return;
    if (!turnRunning || options?.delivery === 'next_turn' || !session.cancel || session.capabilities.cancel === false) return;
    if (causeOfTurn()?.kind !== 'framed' || inputCause({ text }).kind !== 'person') return;
    const ended = new Promise<void>(resolve => turnEnded.push(resolve));
    await session.cancel();
    // The message goes after the stopped turn has ended, or at the deadline whatever the CLI did, never later.
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([ended, new Promise<void>(resolve => { timer = setTimeout(resolve, YIELD_DEADLINE_MS); timer.unref?.(); })]).finally(() => clearTimeout(timer));
  };
  return new Proxy(session, { get(target, key) {
    if (key === 'observe') return observe;
    if (key === 'sendMessage') return async (text: string, options?: AgentMessageOptions) => { await yieldFor(text, options); return target.sendMessage(text, options); };
    if (key === 'sendMessageContent' && target.sendMessageContent) return async (parts: readonly AgentInputPart[], options?: AgentMessageOptions) => {
      await yieldFor(parts.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n'), options);
      return target.sendMessageContent!(parts, options);
    };
    if (key === 'respondToInteraction') return async (requestId: string, response: AgentInteractionResponse) => {
      const original = offered.get(requestId);
      // The person's choice for the chain: recorded, and the adapter hears the ordinary allow once.
      if (original && response.kind === 'tool_approval' && response.decision === 'allow' && response.scope === 'policy' && isChainApprovalPolicy(response.policyId)) {
        // Nothing has reached the adapter yet: a choice that cannot be recorded is a refusal with proof of no effect, so the request stays answerable.
        try { await approvals!.grant(await folder() ?? fail('This session\'s working directory is unknown.')); }
        catch (error) {
          const refusal = error instanceof ChainChoiceRefused ? error : new ChainChoiceRefused('chain_folder_unknown', 'The working directory of this session is unknown, so the choice could not be recorded.');
          try { approvals!.refused(refusal); } catch { /* Noting a refusal cannot change it. */ }
          throw new AgentOperationRefusedError(refusal.code, refusal.message);
        }
        response = ALLOW_ONCE;
      }
      return target.respondToInteraction(requestId, response);
    };
    const value = Reflect.get(target, key, target);
    return typeof value === 'function' ? value.bind(target) : value;
  } });
}
