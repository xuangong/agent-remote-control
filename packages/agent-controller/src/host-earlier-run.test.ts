import { claudeBehaviour } from '@orchardworks/agent-provider-claude';
import { afterEach, describe, expect, it } from 'vitest';

import { createAgentHostRuntime } from './host.js';
import { formatLedger } from './native-processes/launch-ledger.js';
import { simulatedCli } from './test-utils/simulated-cli.js';

/**
 * A Controller that starts after an earlier run of it was killed mid-turn: the CLI that run started may still be writing to the session. The first
 * reconciliation ends it, by the pid and start time that run recorded in its launch ledger, and a page's open waits for that, so the session is
 * opened only after the earlier CLI is gone (reconciler P3, P4).
 */
const closers: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); });

const CONTROLLER = 4000;
const mine = { controller: 'aaaaaaaaaaaa', launch: '4000.k1' };

describe('an open after a Controller restart', () => {
  it('waits until the first reconciliation has ended the CLI the earlier run left writing', async () => {
    const cli = simulatedCli({ behaviour: claudeBehaviour, sessions: { 'thread-1': ['Hello', 'Hi'] } });
    let table!: (started: Map<number, number>) => void;
    const ended: number[] = [];
    const runtime = createAgentHostRuntime({ registrations: [cli.stdioRegistration()], nativeProcesses: {
      marker: mine, controllerPid: CONTROLLER, schedule: () => () => {},
      rows: async () => [], markers: async () => new Map(), end: async () => 'terminated',
      ledger: { read: async () => formatLedger([{ pid: 601, started: 5_000, launch: '3000.k0' }]), write: async () => {},
        startTimes: () => table ? Promise.resolve(new Map()) : new Promise(resolve => { table = resolve; }),
        endProcess: async pid => { ended.push(pid); return 'terminated'; } },
    } });
    closers.push(() => runtime.close());
    const opened = runtime.control({ requestId: 'open-1', method: 'POST', path: '/remote/attach', sessionId: 'agent-thread-1', body: JSON.stringify({ providerId: 'simulated', nativeSessionId: 'thread-1' }) });
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(cli.native('thread-1').resumes).toBe(0);
    table(new Map([[601, 5_000]]));
    expect((await opened).status).toBe(200);
    expect(ended).toEqual([601]);
    expect(cli.native('thread-1').resumes).toBe(1);
  });
});
