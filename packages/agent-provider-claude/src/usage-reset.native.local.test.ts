import { randomUUID } from 'node:crypto';
import { query, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { expect, it } from 'vitest';
import { Channel } from './channel.js';
import { nativeFixture, nativeReply } from './test-utils/native-fixture.js';
import { ClaudeUsage } from './usage.js';

it('uses the native clear boundary for fresh query totals', async () => {
  const fixture = await nativeFixture((_body, response) => nativeReply(response, [{ type: 'text', text: 'RESET_OK' }]));
  const input = new Channel<SDKUserMessage>();
  let sessionId = randomUUID();
  const frames: any[] = [];
  const native = query({ prompt: input, options: { sessionId, cwd: fixture.cwd, model: 'claude-sonnet-4-5-20250929',
    pathToClaudeCodeExecutable: fixture.options.executable, env: { ...process.env, ...fixture.options.env },
    persistSession: true, settingSources: [], systemPrompt: 'Respond briefly.', permissionMode: 'dontAsk' } });
  const pump = (async () => { for await (const frame of native) frames.push(frame); })();
  const send = async (content: string) => {
    const count = frames.filter((frame) => frame.type === 'result').length;
    input.push({ type: 'user', uuid: randomUUID(), session_id: sessionId, parent_tool_use_id: null, message: { role: 'user', content } });
    await expect.poll(() => frames.filter((frame) => frame.type === 'result').length, { timeout: 5000 }).toBe(count + 1);
    return frames.filter((frame) => frame.type === 'result').at(-1);
  };
  try {
    await native.initializationResult();
    const first = await send('FIRST');
    const second = await send('SECOND');
    const cleared = await send('/clear');
    const reset = frames.find((frame) => frame.type === 'conversation_reset');
    expect(reset).toMatchObject({ session_id: sessionId });
    expect(cleared.session_id).not.toBe(sessionId);
    sessionId = cleared.session_id;
    const after = await send('AFTER_CLEAR');
    expect(cleared.modelUsage).toEqual({});
    expect(cleared.total_cost_usd).toBe(0);
    expect(after.total_cost_usd).toBeLessThan(second.total_cost_usd);
    const usage = new ClaudeUsage();
    expect(usage.result(first, undefined)).toMatchObject({ tokenScope: 'runtime', totalTokens: 15 });
    expect(usage.result(second, undefined)).toMatchObject({ tokenScope: 'runtime', totalTokens: 30 });
    expect(usage.result(cleared, undefined)).toMatchObject({ tokenScope: 'runtime', totalTokens: 0, totalCostUsd: 0 });
    expect(usage.result(after, undefined)).toMatchObject({ tokenScope: 'runtime', totalTokens: 15 });
  } finally { input.close(); native.close(); await pump; await fixture.close(); }
}, 15000);

// A Controller resumes a bot's session in a new process after every release: what that process reports must not count the session's past again.
it('restores the session totals on resume, which the usage of the resumed process leaves out', async () => {
  const fixture = await nativeFixture((_body, response) => nativeReply(response, [{ type: 'text', text: 'TURN_OK' }]));
  const sessionId = randomUUID();
  const run = async (resume: boolean) => {
    const input = new Channel<SDKUserMessage>(), frames: any[] = [];
    const native = query({ prompt: input, options: { ...(resume ? { resume: sessionId } : { sessionId }), cwd: fixture.cwd, model: 'claude-sonnet-4-5-20250929',
      pathToClaudeCodeExecutable: fixture.options.executable, env: { ...process.env, ...fixture.options.env },
      persistSession: true, settingSources: [], systemPrompt: 'Respond briefly.', permissionMode: 'dontAsk' } });
    const pump = (async () => { for await (const frame of native) frames.push(frame); })();
    try {
      await native.initializationResult();
      input.push({ type: 'user', uuid: randomUUID(), session_id: sessionId, parent_tool_use_id: null, message: { role: 'user', content: resume ? 'AGAIN' : 'FIRST' } });
      await expect.poll(() => frames.some((frame) => frame.type === 'result'), { timeout: 5000 }).toBe(true);
      return frames.find((frame) => frame.type === 'result');
    } finally { input.close(); native.close(); await pump; }
  };
  try {
    const first = await run(false), resumed = await run(true);
    const total = (result: any) => Object.values(result.modelUsage as Record<string, any>).reduce((sum: number, model: any) => sum + model.inputTokens + model.outputTokens, 0);
    // The assumption: the resumed process's totals hold the first process's usage beside its own turn's.
    expect(total(resumed)).toBeGreaterThan(resumed.usage.input_tokens + resumed.usage.output_tokens);
    expect(total(resumed)).toBe(total(first) + resumed.usage.input_tokens + resumed.usage.output_tokens);
    expect(new ClaudeUsage().result(resumed, undefined)).toMatchObject({ inputTokens: resumed.usage.input_tokens, outputTokens: resumed.usage.output_tokens });
  } finally { await fixture.close(); }
}, 20000);
