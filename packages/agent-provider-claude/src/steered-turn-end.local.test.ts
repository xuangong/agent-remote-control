// Item 52 on the real Claude Code CLI with a scripted model: a session whose earlier process left a background command running is resumed, and the
// first input of the new process runs together with the notification Claude Code queues for that command. The turn must be seen to end.
import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { ClaudeAgentSession } from './session.js';
import { nativeFixture, nativeReply } from './test-utils/native-fixture.js';

it('sees the end of the first turn after a resume that runs with the notification of a background command the earlier process left', async () => {
  let call = 0;
  const fixture = await nativeFixture((_body, response) => {
    call++;
    if (call === 1) nativeReply(response, [{ type: 'tool_use', id: 'toolu_bg1', name: 'Bash', input: { command: 'sleep 60', description: 'background sleep', run_in_background: true } }]);
    else nativeReply(response, [{ type: 'text', text: `REPLY_${call}` }]);
  });
  const options = fixture.options;
  const config = { sessionId: randomUUID(), cwd: fixture.cwd, yolo: true };
  try {
    const first = await ClaudeAgentSession.open(config, options);
    const firstEvents: any[] = [];
    const firstPump = (async () => { for await (const item of first.observe()) if (item.type === 'observation') firstEvents.push(item.event); })();
    await first.sendMessage('Start the background sleep.');
    await expect.poll(() => firstEvents.some(event => event.type === 'turn_completed'), { timeout: 30_000 }).toBe(true);
    // The process ends with its background command, as a Controller restart ends it.
    await first.dispose(); await firstPump;

    const resumed = await ClaudeAgentSession.open(config, options, [], true);
    const events: any[] = [];
    const pump = (async () => { for await (const item of resumed.observe()) if (item.type === 'observation') events.push(item.event); })();
    try {
      await resumed.sendMessage('Does the sleep still run?');
      await expect.poll(() => events.some(event => event.type === 'turn_completed' || event.type === 'turn_failed'), { timeout: 30_000 }).toBe(true);
      expect((await resumed.runtimeInfo()).status).toBe('idle');
      // One turn, ours, ended with the model's reply to it.
      await new Promise(resolve => setTimeout(resolve, 1000));
      expect(events.filter(event => event.type === 'turn_completed')).toHaveLength(1);
      expect(events.some(event => event.type === 'timeline' && event.item.type === 'assistant_message' && /REPLY_/.test(event.item.text))).toBe(true);
    } finally {
      await resumed.dispose(); await pump;
    }
  } finally { await fixture.close(); }
}, 90_000);
