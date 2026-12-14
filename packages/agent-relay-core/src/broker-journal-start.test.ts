import { afterEach, expect, it } from 'vitest';

import { DIGEST, PUBLIC_ID, row, snapshot, startRelay, type Wire } from './test-utils/journal-session-fixture.js';

/**
 * Where a session's history starts, over the real uplink and page sockets (N22): a Controller that asked (`journalStart=1`) hears it may say so,
 * and a window that says it holds the start reaches a page as a tail with nothing older, so no "Load earlier activity" shows above the first message.
 */
const started: Array<{ dispose(): Promise<void> }> = [];
afterEach(async () => { for (const relay of started.splice(0)) await relay.dispose(); });

const items = [{ row: row('m1', 'Hello'), digest: DIGEST }, { row: row('m2', 'World'), digest: DIGEST }];
async function tailOf(behavior: { historyStart?: true }, window: Wire) {
  const r = await startRelay();
  started.push(r);
  const controller = await r.connectController(behavior);
  const registered = controller.inbox.all.find((message: Wire) => message.type === 'registered');
  await controller.open();
  await controller.publish([window, { op: 'head', head: { snapshot: snapshot('idle', 'native-session'), observedAt: 5 } }]);
  const browser = await r.openBrowser();
  browser.send({ type: 'negotiate' });
  await browser.take((message: Wire) => message.type === 'agent_snapshot', 'Snapshot');
  browser.send({ type: 'timeline_request', payload: { requestId: 'tail', agentId: PUBLIC_ID, direction: 'tail', limit: 100 } });
  const page = await browser.take((message: Wire) => message.type === 'timeline_page', 'the tail');
  return { registered, page: page.payload };
}

it('acknowledges journalStart to a Controller that asked, and serves the tail of a window that holds the start with nothing older', async () => {
  const { registered, page } = await tailOf({ historyStart: true }, { op: 'window', items, start: true });
  expect(registered).toMatchObject({ journal: 1, journalStart: 1 });
  expect(page.entries.map((entry: Wire) => entry.item.text)).toEqual(['Hello', 'World']);
  expect(page.hasOlder).toBe(false);
});

it('says nothing of it to a Controller that did not ask, whose registration an older reader validates, and serves its window as before', async () => {
  const { registered, page } = await tailOf({}, { op: 'window', items });
  expect(registered).toMatchObject({ journal: 1 });
  expect(registered).not.toHaveProperty('journalStart');
  expect(page.hasOlder).toBe(true);
});
