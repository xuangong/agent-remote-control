import { expect, it } from 'vitest';
import { render } from '../../test/setup.js';
import type { PresenceView } from '../../kernel/bot-presence-view.js';
import { DeviceLinkContext, type DeviceLink } from '../../kernel/device-link.js';
import type { ConnectionView } from '../../kernel/connection-title.js';
import { AssistantCard } from './AssistantCard.js';

const NOW = Date.parse('2026-12-12T22:30:00Z');
const online: PresenceView = { presence: { state: 'online', asleep: false }, label: 'Online', title: 'Online on Mac mini', detail: 'Ready on Mac mini', picture: { state: 'online', label: 'Online on Mac mini' } };
const link = (connection?: ConnectionView): DeviceLink => ({ claim: () => () => {}, claimTitle: () => () => {}, ...(connection ? { connection } : {}) });
const card = (connection?: ConnectionView) => <DeviceLinkContext.Provider value={link(connection)}><AssistantCard id="berry" name="Berry" presence={online} /></DeviceLinkContext.Provider>;
const role = (root: ParentNode) => root.querySelector('.lab-assistant-card-role')!;

it('says the presence as the last one known while the connection is down, on its line and its dot, and as current when the link is back', async () => {
  const down = await render(card({ state: 'waiting_network', lastLiveAt: NOW - 30_000, now: NOW }));
  expect(role(down).textContent).toBe('Last known: Online, just now');
  expect(role(down).getAttribute('data-connection')).toBe('waiting_network');
  expect(role(down).getAttribute('title')).toMatch(/^Last known: /);
  expect(down.querySelector('[aria-label="Last known: Online on Mac mini, just now"]')).not.toBeNull();
  expect(down.querySelector('.lab-assistant-card-reason')).toBeNull();
  const up = await render(card());
  expect(role(up).textContent).toBe('Online');
  expect(role(up).hasAttribute('data-connection')).toBe(false);
  expect(up.querySelector('[aria-label="Online on Mac mini"]')).not.toBeNull();
  expect(up.querySelector('.lab-assistant-card-reason')?.textContent).toBe('Ready on Mac mini');
});
