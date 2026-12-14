// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { decodeServerMessage, PROTOCOL_VERSION } from '@orchardworks/agent-remote-protocol';

import { render } from '../../test/setup.js';
import { InteractionPanel } from '../InteractionPanel.js';

/** A permission request as the page reads it from the Controller. */
function readRequest(permission: { resource: string; access: string }) {
  const decoded = decodeServerMessage(JSON.stringify({ protocolVersion: PROTOCOL_VERSION, type: 'interaction_requested', payload: { agentId: 'a', request: {
    kind: 'permission_approval', requestId: 'p', summary: 'Use the workspace.', permissions: [{ ...permission, target: '/w' }], allowScopes: ['turn', 'session'] } } }));
  if (decoded.status !== 'ok' || decoded.value.type !== 'interaction_requested' || decoded.value.payload.request.kind !== 'permission_approval') throw new Error(`The request did not decode: ${JSON.stringify(decoded)}`);
  return decoded.value.payload.request;
}

it('says plainly that it does not know a resource or access a later Controller adds, and offers no Allow (protocol.md, Enumerated values)', async () => {
  const container = await render(<InteractionPanel request={readRequest({ resource: 'socket', access: 'execute' })} onResponse={vi.fn()} />);
  expect(container.querySelector('.agent-permission-list strong')?.textContent).toBe('unknown access · unknown resource');
  expect(container.querySelector('[data-scope]')).toBeNull();
  expect(container.querySelector('[data-decision="deny"]')).not.toBeNull();
});

it('names a known resource and access, and offers Allow', async () => {
  const container = await render(<InteractionPanel request={readRequest({ resource: 'filesystem', access: 'write' })} onResponse={vi.fn()} />);
  expect(container.querySelector('.agent-permission-list strong')?.textContent).toBe('write · filesystem');
  expect(container.querySelector('[data-scope]')).not.toBeNull();
});
