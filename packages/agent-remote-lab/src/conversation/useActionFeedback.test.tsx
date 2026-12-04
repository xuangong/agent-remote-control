// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { RemoteOperationError } from '@orchardworks/agent-client';

import { ToastProvider } from '../kernel/Toast.js';
import { render } from '../test/setup.js';
import { useActionFeedback } from './useActionFeedback.js';
import type { LabWorkbenchActions } from './session-workbench-props.js';

/** The failure of an answer to a request shows on the card it was given on; only a failure the card does not show reaches a toast. */
async function answerFailing(error: unknown) {
  let answer: (() => Promise<unknown>) | undefined;
  function Probe() {
    const { actions } = useActionFeedback({ respondToInteraction: async () => { throw error; } } as unknown as LabWorkbenchActions, 'session-1', () => false, []);
    answer = () => actions.respondToInteraction!('r1', { kind: 'tool_approval', decision: 'allow', scope: 'once' }).catch(() => undefined);
    return null;
  }
  const container = await render(<ToastProvider><Probe /></ToastProvider> as ReactNode as never);
  await act(async () => { await answer!(); });
  return container;
}

describe('the failure of an answer to a request', () => {
  it('reaches no toast when the choice for a chain was refused without effect, because the card says why', async () => {
    const container = await answerFailing(new RemoteOperationError('chain_unknown', 'The operation was rejected without side effects.', false));
    expect(container.querySelector('.lab-toast-region')?.textContent).toBe('');
  });
  it('still reaches a toast for any other failure', async () => {
    const container = await answerFailing(new RemoteOperationError('command_failed', 'Agent command failed.', true));
    expect(container.querySelector('.lab-toast-region')?.textContent).toContain('Agent command failed.');
  });
});
