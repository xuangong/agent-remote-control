// Native assumption: how a changed tool schema reaches a Claude session that already loaded the tool (board item 34).
// The real CLI against a scripted model, which records each request body; no model is called.
import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import type { AgentSessionTool, AgentSessionToolNamespace, AgentStreamEvent } from '@orchardworks/agent-provider-sdk';
import { createClaudeCatalog } from './catalog.js';
import { ClaudeAgentSession } from './session.js';
import { nativeFixture, nativeReply } from './test-utils/native-fixture.js';

const calls: Array<{ name: string; args: unknown }> = [];
const toolOf = (name: string, properties: Record<string, unknown>): AgentSessionTool => ({ name, description: `Run ${name} with ${Object.keys(properties).join(', ')}.`,
  inputSchema: { type: 'object', properties, required: [], additionalProperties: false }, execute: async args => { calls.push({ name, args }); return 'OK'; } });
/** Enough tools that Claude Code defers them behind tool search, as it does for a bot's namespace. */
const namespaceOf = (messageProperties: Record<string, unknown>): AgentSessionToolNamespace => ({ name: 'agent_remote', description: 'Agent Remote Control',
  tools: [toolOf('message', messageProperties), ...Array.from({ length: 40 }, (_, index) => toolOf(`helper_${index}`, { value: { type: 'string' } }))] });
const before = { to: { type: 'string' }, text: { type: 'string' } };
const after = { ...before, priority: { type: 'string', enum: ['urgent', 'normal'] } };
const MESSAGE = 'mcp__agent_remote__message';

// The scripted model loads a tool on SEARCH, calls message with a priority on CALL, and answers in text otherwise.
const scripted = () => nativeFixture((body, response) => {
  const last = body.messages?.at(-1);
  const result = Array.isArray(last?.content) ? last.content.find((part: any) => part?.type === 'tool_result') : undefined;
  if (result) { nativeReply(response, [{ type: 'text', text: 'DONE' }]); return; }
  const prompt = typeof last?.content === 'string' ? last.content : JSON.stringify(last?.content ?? '');
  if (prompt.includes('CALL_URGENT')) { nativeReply(response, [{ type: 'tool_use', id: `use-${randomUUID()}`, name: MESSAGE, input: { to: 'a', text: 'b', priority: 'urgent' } }]); return; }
  nativeReply(response, prompt.includes('SEARCH') ? [{ type: 'tool_use', id: `use-${randomUUID()}`, name: 'ToolSearch', input: { query: `select:${MESSAGE}`, max_results: 5 } }] : [{ type: 'text', text: 'IDLE' }]);
});

function driven(session: ClaudeAgentSession) {
  const events: AgentStreamEvent[] = [];
  const pump = (async () => { for await (const item of session.observe()) if (item.type === 'observation') events.push(item.event); })();
  const ended = () => events.filter(event => ['turn_completed', 'turn_failed', 'interaction_requested'].includes(event.type)).length;
  return {
    async turn(text: string) { const count = ended(); await session.sendMessage(text); await expect.poll(ended, { timeout: 30_000 }).toBeGreaterThan(count); },
    async close() { await session.dispose(); await pump.catch(() => {}); },
  };
}

it('keeps the schema of a loaded tool that it sent until the conversation is compacted, and still passes a call the new schema allows', async () => {
  const fixture = await scripted();
  const sessionId = randomUUID(), env = { ...fixture.options.env, ENABLE_TOOL_SEARCH: 'true' };
  const config = { sessionId, cwd: fixture.cwd, model: 'claude-sonnet-4-5-20250929' };
  const sent = () => Object.keys((fixture.bodies.at(-1).tools ?? []).find((item: any) => item.name === MESSAGE)?.input_schema?.properties ?? {});
  try {
    const live = await ClaudeAgentSession.open({ ...config, toolNamespaces: [namespaceOf(before)] }, { ...fixture.options, env });
    const first = driven(live);
    await first.turn('SEARCH');
    await first.turn('loaded');
    expect(sent()).toEqual(['to', 'text']);
    // A change during the session: the server is replaced, and Claude Code keeps sending the schema it recorded.
    await live.updateToolNamespaces([namespaceOf(after)]);
    await first.turn('changed live');
    expect(sent()).toEqual(['to', 'text']);
    await first.close();

    // A Controller update: a new process resumes the conversation with the new tools; loading the tool again changes nothing.
    const resumed = await ClaudeAgentSession.open({ ...config, toolNamespaces: [namespaceOf(after)] }, { ...fixture.options, env, catalog: createClaudeCatalog(env, 5000) }, [], true);
    const second = driven(resumed);
    try {
      await second.turn('SEARCH again');
      await second.turn('resumed');
      expect(sent()).toEqual(['to', 'text']);
      // The call is checked against the server's current schema, so a parameter the recorded one lacks reaches the tool.
      await second.turn('CALL_URGENT');
      expect(calls.at(-1)).toEqual({ name: 'message', args: { to: 'a', text: 'b', priority: 'urgent' } });
      // Compaction ends the record: the next request sends the server's schema.
      await second.turn('/compact');
      await second.turn('compacted');
      expect(sent()).toEqual(['to', 'text', 'priority']);
    } finally { await second.close(); }
  } finally { await fixture.close(); }
}, 120_000);
