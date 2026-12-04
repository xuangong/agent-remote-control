import { act } from 'react';
import { expect, it, vi } from 'vitest';
import { createWindowView, type WindowGroup } from '@orchardworks/agent-remote-protocol';
import { StraySubagents } from './StraySubagents.js';
import { render } from '../../test/setup.js';
import { visibleButton } from '../../test/bot-mode-fixtures.js';

const binding = (id: string, parent?: string) => ({ hostId: 'local', providerId: 'codex', nativeSessionId: id, title: id, ...(parent ? { parentNativeSessionId: parent } : {}) });
const groups: WindowGroup[] = [{ window: { schemaVersion: 3, id: 'g', revision: 0, title: 'g', selectedPrimaryViewId: 'lead', selectedViewId: 'lead',
  views: [createWindowView('lead', binding('lead'), 'primary'), createWindowView('stray', { ...binding('Review transport', 'lead'), nativeSessionId: 'worker' }, 'primary'), createWindowView('orphan', binding('Lost helper', 'gone'), 'primary')] },
  bots: { rank: 'm', members: {} } }];

it('lists each subagent saved as an assistant with its parent, and changes nothing until the person confirms', async () => {
  const apply = vi.fn(async (_steps: Array<{ groupId: string }>) => {});
  const container = await render(<StraySubagents groups={groups} nameOf={(_, viewId) => viewId === 'lead' ? 'Atlas' : viewId} apply={apply} />);
  expect([...container.querySelectorAll('[data-stray-subagent]')].map(item => [item.querySelector('.lab-stray-name')?.textContent, item.querySelector('.lab-stray-parent')?.textContent]))
    .toEqual([['Review transport', 'Subagent of Atlas'], ['Lost helper', 'No parent assistant: it will be removed']]);
  await act(async () => visibleButton(container, 'Clean up…').click());
  expect(apply).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain('Clean up 2 sessions?');
  await act(async () => [...document.querySelectorAll<HTMLButtonElement>('dialog button')].find(button => button.textContent === 'Clean up')!.click());
  expect(apply).toHaveBeenCalledTimes(1);
  const steps = apply.mock.calls[0]![0];
  expect(steps.map(step => step.groupId)).toEqual(['g']);
});

it('is absent when nothing was saved as an assistant, and keeps the dialog with a message when the cleanup fails', async () => {
  const none = await render(<StraySubagents groups={[{ ...groups[0]!, window: { ...groups[0]!.window, views: [groups[0]!.window.views[0]!] } }]} nameOf={() => ''} apply={async () => {}} />);
  expect(none.querySelector('.lab-stray-subagents')).toBeNull();
  const container = await render(<StraySubagents groups={groups} nameOf={() => 'Atlas'} apply={async () => { throw new Error('refused'); }} />);
  await act(async () => visibleButton(container, 'Clean up…').click());
  await act(async () => [...document.querySelectorAll<HTMLButtonElement>('dialog button')].find(button => button.textContent === 'Clean up')!.click());
  expect(document.querySelector('dialog [role="alert"]')?.textContent).toContain('The cleanup did not finish');
});

it('lists sub-sessions saved as plain views by name with their bot', async () => {
  const sessions: WindowGroup[] = [{ window: { schemaVersion: 3, id: 'g', revision: 0, title: 'g', selectedPrimaryViewId: 'lead', selectedViewId: 'lead',
    views: [createWindowView('lead', binding('lead'), 'primary'), createWindowView('yam', { ...binding('yam'), title: 'Yam', subSessionOf: { hostId: 'local', providerId: 'codex', nativeSessionId: 'lead' } }, 'primary'),
      createWindowView('hatch', { ...binding('hatch'), title: 'Hatch 2', subSessionOf: { hostId: 'local', providerId: 'codex', nativeSessionId: 'gone' } }, 'primary')] }, bots: { rank: 'm', members: {} } }];
  const apply = vi.fn(async (_steps: Array<{ groupId: string; operation: { type: string } }>) => {});
  const container = await render(<StraySubagents groups={sessions} nameOf={(_, viewId) => viewId === 'lead' ? 'Puff' : viewId} apply={apply} />);
  expect([...container.querySelectorAll('[data-stray-subagent]')].map(item => [item.querySelector('.lab-stray-name')?.textContent, item.querySelector('.lab-stray-parent')?.textContent]))
    .toEqual([['Yam', 'Work session of Puff'], ['Hatch 2', 'No parent assistant: it will be removed']]);
  await act(async () => visibleButton(container, 'Clean up…').click());
  await act(async () => [...document.querySelectorAll<HTMLButtonElement>('dialog button')].find(button => button.textContent === 'Clean up')!.click());
  expect(apply.mock.calls[0]![0][0]!.operation.type).toBe('batch');
});
