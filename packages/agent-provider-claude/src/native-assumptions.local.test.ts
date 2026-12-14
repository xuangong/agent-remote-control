import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { readUnknownNativeEvent, type ProviderObservation } from '@orchardworks/agent-provider-sdk';
import { followSession } from '@orchardworks/agent-provider-sdk/conformance';

import { query } from '@anthropic-ai/claude-agent-sdk';
import { claudeBehaviour } from './behaviour.js';
import { ClaudeAgentSession } from './session.js';
import { ClaudeAgentProvider } from './provider.js';
import { recording, recordingNames } from './recordings.js';
import { nativeFixture, nativeReply } from './test-utils/native-fixture.js';

/**
 * The native assumption checks of Claude Code (step B5, section 4.4 of `docs/superpowers/specs/2026-11-21-requirements-vs-external-dependencies.md`):
 * what the adapter declares (`behaviour.ts`) and what its recordings record, re-verified against the installed CLI, which updates itself.
 * Run nightly or by hand with `pnpm test:native:claude`, which also runs the recorder against the committed recordings and the terminal
 * fork. A difference fails loudly and names the declared field it contradicts. The CLI runs against a scripted model in a temporary
 * CLAUDE_CONFIG_DIR: nothing signs in, and no session of the person's own Claude Code is touched. Build the package first: the catalog
 * worker that reads a transcript is a built file.
 */
const executable = process.env.AGENT_CLAUDE_TEST_EXECUTABLE ?? 'claude';
const installed = /^(\d+\.\d+\.\d+) \(Claude Code\)/m.exec(execFileSync(executable, ['--version'], { encoding: 'utf8', timeout: 5000 }))?.[1];
const MODEL = 'claude-sonnet-4-5-20250929';
const INPUT_ID = '5c0e2a7b-4d1f-4e8a-9b63-2f7d0c9e1a44';

describe(`the installed Claude Code (${installed ?? 'no version'}) against the declaration and the recordings`, () => {
  it('is the version the declaration was verified on (verifiedVersion)', () => {
    expect(installed, `verifiedVersion ${claudeBehaviour.verifiedVersion}: the installed CLI is Claude Code ${installed}. Run these checks against it and update verifiedVersion in behaviour.ts`).toBe(claudeBehaviour.verifiedVersion);
  });

  it('made the recordings (their cli header)', () => {
    const others = recordingNames().flatMap(name => recording(name).cli?.version === installed ? [] : [`${name} (${recording(name).cli?.version ?? 'none'})`]);
    expect(others, `recordings made with another Claude Code than the installed ${installed}: record them again with RECORD_JOURNAL_FIXTURES=1 pnpm test:native:claude, then review the diff and the golden rows`).toEqual([]);
  });

  it("keeps the uuid a message is sent with, live and in the transcript read again (input.identity 'echoes_client_id'), and sends nothing the adapter does not know", async () => {
    const fixture = await nativeFixture((_body, response) => nativeReply(response, [{ type: 'text', text: 'NATIVE_OK', deltas: ['NATIVE', '_OK'] }]));
    const diagnostics: string[] = [];
    const provider = new ClaudeAgentProvider({ ...fixture.options, onDiagnostic: line => diagnostics.push(line) });
    try {
      const session = await provider.createSession({ cwd: fixture.cwd, model: MODEL, permissionMode: 'bypassPermissions' });
      const seen = followSession(session);
      await seen.boundary();
      await session.sendMessage('Answer', { inputId: INPUT_ID });
      await seen.until(() => seen.liveEvents().some(event => event.type === 'turn_completed'), 'the end of the turn', 30_000);
      const handle = (await session.runtimeInfo()).persistence!;
      await session.dispose(); await seen.done;
      const again = await provider.resumeSession(handle);
      const reread = followSession(again);
      await reread.boundary();
      await again.dispose(); await reread.done;
      const ids = (observations: ProviderObservation[]) => observations.flatMap(({ event }) => event.type === 'timeline' && event.item.type === 'user_message' ? [event.item.clientMessageId] : []);
      expect(ids(seen.journal()), 'input.identity live').toContain(INPUT_ID);
      expect(ids(reread.history()), 'input.identity in the transcript').toContain(INPUT_ID);
      // A normal turn, live and read again, holds no message or record of a kind the adapter does not know (gap 10).
      expect(diagnostics.flatMap(line => { const unknown = readUnknownNativeEvent(line); return unknown ? [`${unknown.delivery} ${unknown.kind}`] : []; }), 'events of a kind the adapter does not know').toEqual([]);
    } finally { await provider.dispose(); await fixture.close(); }
  }, 90_000);

  it('says when a background command starts and ends (background_tasks_changed), so the adapter counts it while it runs (item 54)', async () => {
    let call = 0;
    const fixture = await nativeFixture((_body, response) => {
      call++;
      if (call === 1) nativeReply(response, [{ type: 'tool_use', id: 'toolu_bg', name: 'Bash', input: { command: 'sleep 3', description: 'background sleep', run_in_background: true } }]);
      else nativeReply(response, [{ type: 'text', text: `BACKGROUND_${call}` }]);
    });
    const frames: any[] = [];
    const session = await ClaudeAgentSession.open({ sessionId: crypto.randomUUID(), cwd: fixture.cwd, model: MODEL, yolo: true }, { ...fixture.options, query: args => {
      const native = query(args);
      return new Proxy(native, { get(target, key) {
        if (key === Symbol.asyncIterator) return async function* () { for await (const frame of target) { frames.push(frame); yield frame; } };
        const value = Reflect.get(target, key, target);
        return typeof value === 'function' ? value.bind(target) : value;
      } });
    } });
    const signals = () => {
      const system = frames.filter(frame => frame.type === 'system');
      return { level: system.some(frame => frame.subtype === 'background_tasks_changed' && frame.tasks?.length),
        started: system.some(frame => frame.subtype === 'task_started' && frame.is_backgrounded === true),
        notified: system.some(frame => frame.subtype === 'task_notification'),
        result: frames.some(frame => frame.type === 'user' && JSON.stringify(frame.message?.content ?? '').includes('running in background')) };
    };
    try {
      await session.sendMessage('Start a background sleep.');
      await expect.poll(() => frames.some(frame => frame.type === 'result'), { timeout: 30_000 }).toBe(true);
      const busy = !session.nativeState().quiet, seen = signals();
      // The facts of this version, for the record of the run.
      console.log(`Claude Code ${installed}: background command signals ${JSON.stringify(seen)}`);
      expect(seen.result, `precondition: Claude Code ${installed} ran the command in the foreground, so there is no background work to count (is CLAUDE_CODE_DISABLE_BACKGROUND_TASKS set in its settings or environment?)`).toBe(true);
      expect(seen.level && busy, `Claude Code ${installed} sent ${JSON.stringify(seen)} for a running background command and the adapter counts none: background tracking (busy state, restart notices, budget protection) is lost`).toBe(true);
      await expect.poll(() => session.nativeState().quiet, { timeout: 30_000, message: `Claude Code ${installed}: the adapter still counts the background command after it ended (${JSON.stringify(signals())})` }).toBe(true);
    } finally { await session.dispose(); await fixture.close(); }
  }, 90_000);

  it('wakes itself to report a background command that completed, saying so first, so the job reads finished once, after the report (N24)', async () => {
    let call = 0;
    const fixture = await nativeFixture((_body, response) => {
      call++;
      if (call === 1) nativeReply(response, [{ type: 'tool_use', id: 'toolu_bg', name: 'Bash', input: { command: 'sleep 2; echo MARK', description: 'background sleep', run_in_background: true } }]);
      else nativeReply(response, [{ type: 'text', text: `REPORT_${call}` }]);
    });
    const session = await ClaudeAgentSession.open({ sessionId: crypto.randomUUID(), cwd: fixture.cwd, model: MODEL, yolo: true }, fixture.options);
    // What the session reads after each of its updates: working (a turn), background (a task runs) or finished.
    const states: string[] = [];
    const reports: string[] = [];
    const follow = (async () => {
      for await (const item of session.observe()) {
        if (item.type !== 'observation') continue;
        const event = item.event as { type: string; activeTurnId?: string | null; runtimeInfo?: { status: string; backgroundTasks?: { status: string }[] } };
        if (event.type === 'turn_completed') reports.push('turn_completed');
        if (event.type !== 'runtime_updated' || !event.runtimeInfo) continue;
        const state = event.activeTurnId || event.runtimeInfo.status !== 'idle' ? 'working'
          : event.runtimeInfo.backgroundTasks?.some(task => task.status === 'running') ? 'background' : 'finished';
        if (states.at(-1) !== state) states.push(state);
      }
    })();
    try {
      await session.sendMessage('Start a background sleep, then report it.');
      await expect.poll(() => reports.length, { timeout: 30_000, message: `Claude Code ${installed}: no wake turn reported the background command (${JSON.stringify(states)})` }).toBe(2);
      expect(states.slice(states.indexOf('background')), `Claude Code ${installed}: the session read ${JSON.stringify(states)}; a job must read finished once, after the turn that reports it`)
        .toEqual(['background', 'working', 'finished']);
    } finally { await session.dispose(); await follow.catch(() => undefined); await fixture.close(); }
  }, 90_000);
});
