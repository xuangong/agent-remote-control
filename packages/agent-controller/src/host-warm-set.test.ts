import { claudeBehaviour } from '@orchardworks/agent-provider-claude';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createAgentHostRuntime } from './host.js';
import { simulatedCli } from './test-utils/simulated-cli.js';

/**
 * The Controller beside a CLI, as it starts: the Relay's ranked keep-warm set arrives with the shown sessions, and the Controller resumes the members in rank order, two at a time, so the
 * page's open that follows finds them resident. The CLI is played by the simulator through the managed stdio directory.
 */
const closers: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); vi.useRealTimers(); });

const NAMES = ['thread-1', 'thread-2', 'thread-3', 'thread-4'];
const member = (name: string) => ({ sessionKey: `simulated:${name}`, agentId: `agent-${name}` });
function controller(resumeMs = 1000) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  const cli = simulatedCli({ behaviour: claudeBehaviour, sessions: Object.fromEntries(NAMES.map(name => [name, ['Hello', 'Hi']])) });
  cli.faults.slowResume(resumeMs);
  const runtime = createAgentHostRuntime({ registrations: [cli.stdioRegistration()] });
  closers.push(() => runtime.close());
  const resumed = () => NAMES.filter(name => cli.native(name).resumes > 0);
  const attach = (name: string) => runtime.control({ requestId: `open-${name}`, method: 'POST', path: '/remote/attach', sessionId: `agent-${name}`, body: JSON.stringify({ providerId: 'simulated', nativeSessionId: name }) });
  return { cli, runtime, resumed, attach };
}

describe('the keep-warm set after a Controller start', () => {
  it('resumes the members in rank order two at a time, and the next as soon as one is ready', async () => {
    const { cli, runtime } = controller();
    runtime.setRelayConnected(true);
    runtime.sessionsShown([], { members: NAMES.map(member), limit: 8 });
    await vi.advanceTimersByTimeAsync(10);
    expect(NAMES.map(name => cli.native(name).resumes)).toEqual([1, 1, 0, 0]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(NAMES.map(name => cli.native(name).resumes)).toEqual([1, 1, 1, 1]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(runtime.warmView()).toMatchObject({ enabled: true, limit: 8, warm: 4, starting: 0, capped: 0 });
  });
  it('finds the member resident when the page opens it: the open starts no second resume and costs no wait', async () => {
    const { cli, runtime, attach } = controller();
    runtime.setRelayConnected(true);
    runtime.sessionsShown([], { members: NAMES.map(member), limit: 8 });
    await vi.advanceTimersByTimeAsync(3000);
    const before = Date.now();
    const opened = await attach('thread-1');
    expect(opened.status).toBe(200);
    expect(Date.now() - before).toBe(0);
    expect(cli.native('thread-1').resumes).toBe(1);
  });
  it('keeps no more members than the limit and none when warming is off', async () => {
    const { runtime, resumed } = controller();
    runtime.setRelayConnected(true);
    runtime.sessionsShown([], { members: NAMES.map(member), limit: 1 });
    await vi.advanceTimersByTimeAsync(5000);
    expect(resumed()).toEqual(['thread-1']);
    runtime.sessionsShown([], { members: NAMES.map(member), limit: 0 });
    expect(runtime.warmView()).toMatchObject({ enabled: false, warm: 0 });
  });
  it('waits for the Relay connection before resuming anything, then starts', async () => {
    const { runtime, resumed } = controller();
    runtime.sessionsShown([], { members: NAMES.map(member), limit: 8 });
    await vi.advanceTimersByTimeAsync(5000);
    expect(resumed()).toEqual([]);
    runtime.setRelayConnected(true);
    await vi.advanceTimersByTimeAsync(10);
    expect(resumed()).toEqual(['thread-1', 'thread-2']);
    await vi.advanceTimersByTimeAsync(3000);
  });
  it('lets a session that left the set go by its own idle rule, not by force', async () => {
    const { cli, runtime } = controller(1);
    runtime.setRelayConnected(true);
    runtime.sessionsShown([], { members: [member('thread-1')], limit: 8 });
    await vi.advanceTimersByTimeAsync(100);
    runtime.sessionsShown([], { members: [], limit: 8 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(cli.native('thread-1').clients).toBe(1);
  });
});
