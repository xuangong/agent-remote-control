import { describe, expect, it } from 'vitest';
import type { AgentCapabilities, AgentGoalRequest, AgentRuntimeInfo, AgentSession, AgentSessionGoal, ProviderStreamItem } from '@orchardworks/agent-provider-sdk';
import { AgentManager } from './agent-manager.js';

const capabilities: AgentCapabilities = { history: true, sendMessage: true, steer: false, cancel: false, readResource: false, interactions: { question: false, planApproval: false, toolApproval: false } };
const loopGoal: AgentSessionGoal = { objective: 'all tests pass', status: 'active', iterations: 2, lastReason: 'two tests fail' };
const nativeGoal: AgentSessionGoal = { objective: 'native', status: 'paused' };

/** A session whose runtime updates and goal requests the test drives. */
function open(setGoal?: (request: AgentGoalRequest) => Promise<void>) {
  const queue: ProviderStreamItem[] = [{ type: 'history_boundary' }];
  let wake = () => {}, closed = false, info: AgentRuntimeInfo = { providerId: 'fixture', sessionId: 'native', status: 'idle' };
  const session: AgentSession = {
    capabilities,
    async *observe() { while (!closed) { const next = queue.shift(); if (next) yield next; else await new Promise<void>(resolve => { wake = resolve; }); } },
    async runtimeInfo() { return info; }, async sendMessage() {}, async respondToInteraction() {},
    ...(setGoal ? { setGoal } : {}),
    async dispose() { closed = true; wake(); },
  };
  const update = (next: Partial<AgentRuntimeInfo>, key: string) => { info = { ...info, ...next }; queue.push({ type: 'observation', sourceKey: key, occurredAt: 1, delivery: 'live', event: { type: 'runtime_updated', provider: 'fixture', runtimeInfo: info } }); wake(); };
  return { session, update };
}
const attach = (session: AgentSession) => AgentManager.attach({ agentId: 'agent', provider: { providerId: 'fixture', displayName: 'Fixture' }, session, epoch: 'epoch' });

describe('the goal of a session the Relay keeps', () => {
  it('shows in the runtime information, and goes when it is cleared', async () => {
    const { session } = open();
    const manager = await attach(session);
    try {
      await manager.ready;
      const seen: unknown[] = [];
      manager.subscribe(event => { if (event.type === 'agent_state') seen.push(event.snapshot.payload.runtimeInfo.goal); });
      manager.setGoalOverlay(loopGoal);
      expect(manager.snapshot().payload.runtimeInfo.goal).toEqual(loopGoal);
      manager.setGoalOverlay(loopGoal);
      expect(seen).toEqual([loopGoal]);
      manager.setGoalOverlay(undefined);
      expect(manager.snapshot().payload.runtimeInfo.goal).toBeUndefined();
    } finally { await manager.close(); }
  });

  it('stays in the runtime information when the CLI reports its own state, and a goal of the CLI does not hide it', async () => {
    const { session, update } = open();
    const manager = await attach(session);
    try {
      await manager.ready;
      manager.setGoalOverlay(loopGoal);
      update({ status: 'running' }, 'running');
      await expect.poll(() => manager.snapshot().payload.status).toBe('running');
      expect(manager.snapshot().payload.runtimeInfo.goal).toEqual(loopGoal);
      update({ goal: nativeGoal }, 'native-goal');
      await expect.poll(() => manager.snapshot().payload.runtimeInfo.goal).toEqual(loopGoal);
    } finally { await manager.close(); }
  });
});

describe('a goal asked of the CLI by a bot', () => {
  it('reaches the adapter, and the runtime information is read again after it', async () => {
    const asked: AgentGoalRequest[] = [];
    let ref!: ReturnType<typeof open>;
    ref = open(async request => { asked.push(request); ref.update({ goal: nativeGoal }, 'goal-set'); });
    const manager = await attach(ref.session);
    try {
      await manager.ready;
      await manager.setGoal({ kind: 'set', objective: 'native' });
      expect(asked).toEqual([{ kind: 'set', objective: 'native' }]);
      await expect.poll(() => manager.snapshot().payload.runtimeInfo.goal).toEqual(nativeGoal);
    } finally { await manager.close(); }
  });

  it('is refused by a CLI that keeps no goal a program may set', async () => {
    const { session } = open();
    const manager = await attach(session);
    try { await manager.ready; await expect(manager.setGoal({ kind: 'clear' })).rejects.toThrow('set_goal'); } finally { await manager.close(); }
  });
});
