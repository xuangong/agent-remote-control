// Item 52 on the real Claude Code CLI with a scripted model: a session whose earlier process left a background command running is resumed, and the
// first input of the new process runs together with the notification Claude Code queues for that command. The turn must be seen to end.
// The condition is Claude Code's own: on resume it runs the notification's turn while our input waits in its queue (a result before our input's
// `started`), as 2.1.335 does. The test checks that this happened before it checks the adapter, so a CLI that stops doing it fails the assumption
// with its version instead of passing without setting up the case.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { query } from '@anthropic-ai/claude-agent-sdk';
import { ClaudeAgentSession } from './session.js';
import { nativeFixture, nativeReply } from './test-utils/native-fixture.js';

it('sees the end of the first turn after a resume that runs with the notification of a background command the earlier process left', async () => {
  let call = 0;
  const fixture = await nativeFixture((_body, response) => {
    call++;
    if (call === 1) nativeReply(response, [{ type: 'tool_use', id: 'toolu_bg1', name: 'Bash', input: { command: 'sleep 60', description: 'background sleep', run_in_background: true } }]);
    else nativeReply(response, [{ type: 'text', text: `REPLY_${call}` }]);
  });
  // Every frame the CLI gives, to check the condition it set up.
  const frames: any[] = [];
  const options = { ...fixture.options, query: (args: Parameters<typeof query>[0]) => {
    const native = query(args);
    return new Proxy(native, { get(target, key) {
      if (key === Symbol.asyncIterator) return async function* () { for await (const frame of target) { frames.push(frame); yield frame; } };
      const value = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    } });
  } };
  const version = execFileSync(fixture.options.executable, ['--version'], { encoding: 'utf8' }).trim();
  const config = { sessionId: randomUUID(), cwd: fixture.cwd, yolo: true };
  try {
    const first = await ClaudeAgentSession.open(config, options);
    const firstEvents: any[] = [];
    const firstPump = (async () => { for await (const item of first.observe()) if (item.type === 'observation') firstEvents.push(item.event); })();
    await first.sendMessage('Start the background sleep.');
    await expect.poll(() => firstEvents.some(event => event.type === 'turn_completed'), { timeout: 30_000 }).toBe(true);
    // The background command runs when the process ends, so the resumed process has a notification to queue for it.
    await expect.poll(() => first.nativeState().quiet, { timeout: 10_000, message: `precondition: Claude Code ${version} reported no background command after the first turn (no background_tasks_changed); native-assumptions.local.test.ts > "says when a background command starts and ends…" says why` }).toBe(false);
    // The process ends with its background command, as a Controller restart ends it.
    await first.dispose(); await firstPump;

    const resumed = await ClaudeAgentSession.open(config, options, [], true);
    const resumedFrom = frames.length;
    const events: any[] = [];
    const pump = (async () => { for await (const item of resumed.observe()) if (item.type === 'observation') events.push(item.event); })();
    try {
      await resumed.sendMessage('Does the sleep still run?');
      // Our input is the command the resumed process queued; the CLI is done once a result names it.
      const later = () => frames.slice(resumedFrom);
      await expect.poll(() => later().some(frame => frame.type === 'command_lifecycle' && frame.state === 'queued'), { timeout: 30_000 }).toBe(true);
      const ours = later().find(frame => frame.type === 'command_lifecycle' && frame.state === 'queued')!.command_uuid as string;
      await expect.poll(() => later().some(frame => frame.type === 'result' && frame.user_message_uuid === ours), { timeout: 30_000 }).toBe(true);
      // The assumption: Claude Code ended a turn of its own (the notification's) while our input waited in its queue.
      const started = later().findIndex(frame => frame.type === 'command_lifecycle' && frame.command_uuid === ours && frame.state === 'started');
      expect(later().slice(0, started).some(frame => frame.type === 'result'),
        `Claude Code ${version} no longer runs the notification of a background command the earlier process left before a queued input; R1a's first rule may be unneeded`).toBe(true);
      // The adapter: one turn, ours, ended with the model's reply to it, and the session is idle.
      await expect.poll(async () => (await resumed.runtimeInfo()).status, { timeout: 5_000 }).toBe('idle');
      expect(events.filter(event => event.type === 'turn_completed')).toEqual([expect.objectContaining({ turnId: ours })]);
      expect(events.some(event => event.type === 'timeline' && event.item.type === 'assistant_message' && /REPLY_/.test(event.item.text))).toBe(true);
    } finally {
      await resumed.dispose(); await pump;
    }
  } finally { await fixture.close(); }
}, 90_000);
