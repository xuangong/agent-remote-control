import { afterEach, describe, expect, it } from 'vitest';
import { subSessionActivity, taskView, type TeamHostCall } from '@orchardworks/agent-remote-protocol';
import { botsHarness } from './test-utils/bots-harness.js';

// A Controller restart ends the turns and background work of its sub-sessions (sub-session results R8): the Host's Team runtime and the Relay's broker,
// wired as they are, over fake native sessions.
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); });
const owner = { providerId: 'codex', nativeSessionId: 'worker', title: 'Chief' };
const createSub = { action: 'create_sub_session' as const, owner, operationId: 'op', name: 'Scroll fixes', prompt: 'Run the scroll acceptance.' };

async function started(options: { failRestartReports?: number } = {}) {
  const calls: TeamHostCall[] = [];
  let failures = options.failRestartReports ?? 0;
  const h = await botsHarness({ tasks: true, intercept: async (call, forward) => {
    calls.push(call);
    if (call.action === 'sub_restarted' && failures > 0) { failures--; throw new Error('The Relay is unreachable.'); }
    return forward(call);
  } });
  cleanups.push(() => h.close());
  await h.host(createSub);
  const worker = h.created[0]!.id;
  await h.runtime.tick();
  const sub = () => h.teams().find(team => team.task)!;
  const toWorker = () => h.sessions.get(worker)!.deliveries.map(delivery => delivery.text);
  const toOwner = () => h.sessions.get('worker')!.deliveries.map(delivery => delivery.text);
  const restartReports = () => calls.filter(call => call.action === 'sub_restarted');
  return { h, worker, sub, toWorker, toOwner, restartReports };
}

describe('a Controller restart and the sub-sessions it kept', () => {
  it('tells the sub-session whose turn it ended to resume, and its bot, and no turn stays in flight', async () => {
    const f = await started();
    f.h.busy(f.worker, true);
    await f.h.runtime.tick();
    expect(subSessionActivity(taskView(f.sub()))).toBe('working');
    await f.h.restart();
    await f.h.runtime.tick(); await f.h.runtime.tick();
    expect(f.restartReports()).toHaveLength(1);
    expect(f.toWorker().at(-1)).toContain('The Controller on this computer restarted');
    expect(f.toWorker().at(-1)).toContain('Your running turn ended with its earlier run');
    expect(f.sub().task!.result).toMatchObject({ outcome: 'interrupted' });
    expect(f.toOwner().at(-1)).toMatch(/^\[Sub-session \S+ · interrupted · Scroll fixes\]\n\[Its running turn ended when the Controller on its computer restarted/);
    // The resume input started a turn; once that turn ends the sub-session is idle.
    await f.h.host({ action: 'sub_turn_end', teamId: f.sub().id, memberId: f.sub().members[0]!.id, outcome: 'finished', text: 'Resumed and finished.' });
    expect(subSessionActivity(taskView(f.sub()))).toBe('idle');
  });

  it('tells the sub-session whose background work it ended which work ended, and it is no longer held as working', async () => {
    const f = await started();
    await f.h.host({ action: 'sub_turn_end', teamId: f.sub().id, memberId: f.sub().members[0]!.id, outcome: 'finished', text: 'Started the acceptance run and a load logger.', background: 2 });
    expect(subSessionActivity(taskView(f.sub()))).toBe('working');
    await f.h.restart();
    await f.h.runtime.tick(); await f.h.runtime.tick();
    expect(f.sub().task!.background).toBeUndefined();
    expect(f.toWorker().at(-1)).toContain('Your 2 background tasks (background commands, monitors, subagents) ended with its earlier run');
    expect(f.toOwner().at(-1)).toContain('Its 2 background tasks (background commands, monitors, subagents) ended when the Controller on its computer restarted');
  });

  it('carries the last reported checkpoint once and requires verification before further work', async () => {
    const f = await started();
    await f.h.host({ action: 'sub_update', owner: { providerId: 'codex', nativeSessionId: f.worker },
      currentStep: 'Patch saved at commit abcd. Validation still pending.' });
    await f.h.restart();
    await f.h.runtime.tick(); await f.h.runtime.tick();
    expect(f.restartReports()).toHaveLength(1);
    expect(f.toWorker()).toHaveLength(2);
    expect(f.toWorker()[1]).toContain('Patch saved at commit abcd. Validation still pending.');
    expect(f.toWorker()[1]).toContain('If a side effect is uncertain, stop');
  });

  it('reports nothing for a turn that runs in the new run, which reports its own end', async () => {
    const f = await started();
    f.h.busy(f.worker, true);
    await f.h.runtime.tick();
    await f.h.restart();
    f.h.busy(f.worker, true);
    await f.h.runtime.tick(); await f.h.runtime.tick();
    expect(f.restartReports()).toEqual([]);
    expect(subSessionActivity(taskView(f.sub()))).toBe('working');
  });

  it('reports nothing in a run that started the sub-session itself, or for one that was idle', async () => {
    const f = await started();
    f.h.busy(f.worker, true);
    await f.h.runtime.tick();
    f.h.busy(f.worker, false);
    await f.h.runtime.tick();
    expect(f.restartReports()).toEqual([]);
    await f.h.host({ action: 'sub_turn_end', teamId: f.sub().id, memberId: f.sub().members[0]!.id, outcome: 'finished', text: 'Done.' });
    await f.h.restart();
    await f.h.runtime.tick(); await f.h.runtime.tick();
    expect(f.restartReports()).toEqual([]);
    expect(subSessionActivity(taskView(f.sub()))).toBe('idle');
  });

  it('retries a report the Relay did not take before it delivers anything to the session', async () => {
    const f = await started({ failRestartReports: 1 });
    f.h.busy(f.worker, true);
    await f.h.runtime.tick();
    await f.h.restart();
    await f.h.runtime.tick();
    expect(f.restartReports()).toHaveLength(1);
    expect(f.sub().task!.result).toBeUndefined();
    await f.h.runtime.tick(); await f.h.runtime.tick();
    expect(f.restartReports()).toHaveLength(2);
    expect(f.toWorker().filter(text => text.includes('The Controller on this computer restarted'))).toHaveLength(1);
  });
});
