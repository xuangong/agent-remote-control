import { claudeBehaviour } from '@orchardworks/agent-provider-claude';
import { afterEach, describe, expect, it } from 'vitest';

import { createAgentHostRuntime } from './host.js';
import { formatLaunchMarker } from './native-processes/launch-marker.js';
import type { ReconcileRow } from './native-processes/reconcile.js';
import { simulatedCli } from './test-utils/simulated-cli.js';

/**
 * A Controller that starts after an earlier run of it was killed mid-turn: the CLI that run started may still be writing to the session. The first
 * reconciliation ends it, and a page's open waits for that, so the session is opened only after the earlier CLI is gone (reconciler P4).
 */
const closers: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); });

const CONTROLLER = 4000;
const mine = { controller: 'aaaaaaaaaaaa', launch: '4000.k1' }, earlier = { controller: 'aaaaaaaaaaaa', launch: '3000.k0' };

describe('an open after a Controller restart', () => {
  it('waits until the first reconciliation has ended the CLI the earlier run left writing', async () => {
    const cli = simulatedCli({ behaviour: claudeBehaviour, sessions: { 'thread-1': ['Hello', 'Hi'] } });
    let table!: (rows: ReconcileRow[]) => void;
    const ended: number[] = [];
    const runtime = createAgentHostRuntime({ registrations: [cli.stdioRegistration()], nativeProcesses: {
      marker: mine, controllerPid: CONTROLLER, schedule: () => () => {},
      rows: () => table ? Promise.resolve([]) : new Promise(resolve => { table = resolve; }),
      markers: async () => new Map([[601, formatLaunchMarker(earlier)]]),
      end: async pid => { ended.push(pid); return 'terminated'; },
    } });
    closers.push(() => runtime.close());
    const opened = runtime.control({ requestId: 'open-1', method: 'POST', path: '/remote/attach', sessionId: 'agent-thread-1', body: JSON.stringify({ providerId: 'simulated', nativeSessionId: 'thread-1' }) });
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(cli.native('thread-1').resumes).toBe(0);
    table([{ pid: 601, ppid: 1, started: 0 }]);
    expect((await opened).status).toBe(200);
    expect(ended).toEqual([601]);
    expect(cli.native('thread-1').resumes).toBe(1);
  });
});
