import { act } from 'react';
import { expect, it, vi } from 'vitest';
import { render } from '../../test/setup.js';
import { HttpPreviewClient } from '@orchardworks/agent-client';
import type { RemoteHost } from '../../kernel/remote-host.js';
import { ComputerSettings, type ComputerServices } from './ComputerSettings.js';

const DAY = Date.UTC(2026, 10, 28, 12, 0, 0);
const controller = { version: '0.3.19', platform: 'darwin', arch: 'arm64', nodeMajor: 22 } as RemoteHost['controller'];
const offline: RemoteHost = { id: 'studio', name: 'Studio Mac', online: false, managed: true, controller, providers: [{ providerId: 'codex', displayName: 'Codex' }] };
const gone: RemoteHost = { id: 'old', name: 'Old Mac', online: false, uninstalled: true, uninstalledAt: DAY, managed: true, controller, providers: [{ providerId: 'codex', displayName: 'Codex' }] };
const services = (hosts: RemoteHost[], extra: Partial<ComputerServices['service']> = {}): ComputerServices => ({
  hosts, loaded: true, previewClient: new HttpPreviewClient('http://localhost/'), tunnelService: { status: async () => { throw new Error('unused'); }, start: async () => { throw new Error('unused'); }, stop: async () => { throw new Error('unused'); } } as ComputerServices['tunnelService'],
  service: { hosts: async () => ({ hosts }), pair: async () => { throw new Error('unused'); }, ...extra }, openPreviewSource: () => undefined, onRevoked: () => undefined });
const labels = (root: ParentNode) => [...root.querySelectorAll('button')].map(item => item.textContent);

it('shows an uninstalled computer as Uninstalled with its date, and an offline one as Offline', async () => {
  history.replaceState(null, '', '/');
  const container = await render(<ComputerSettings services={services([offline, gone])} visible />);
  const card = (id: string) => container.querySelector(`.lab-host-card[data-host-id="${id}"]`)!;
  expect(card('old').textContent).toContain('Uninstalled');
  expect(card('old').textContent).toContain('Nov 28, 2026');
  expect(card('old').textContent).not.toMatch(/offline/i);
  expect(card('old').getAttribute('data-uninstalled')).toBe('true');
  expect(card('studio').textContent).toContain('Offline');
  expect(card('studio').textContent).not.toContain('Uninstalled');
  expect(container.querySelector('.lab-host-lead')?.textContent).toBe('All computers offline');
});

it('says all computers are uninstalled when none is anything else', async () => {
  history.replaceState(null, '', '/');
  const container = await render(<ComputerSettings services={services([gone])} visible />);
  expect(container.querySelector('.lab-host-lead')?.textContent).toBe('All computers uninstalled');
});

it('opens an uninstalled computer to Remove and how to reinstall, with no Update, agents or tunnel', async () => {
  history.replaceState(null, '', '/');
  const revoke = vi.fn(async () => undefined);
  const container = await render(<ComputerSettings services={services([gone], { revoke, pair: async () => ({ key: 'arc_key', expiresAt: '2030-01-01T00:00:00Z', serverUrl: 'https://relay.test' }) })} visible />);
  await act(async () => (container.querySelector('.lab-host-open') as HTMLButtonElement).click());
  const page = container.querySelector('.lab-host-page')!;
  expect(page.querySelector('h2')?.textContent).toBe('Old Mac');
  expect(page.querySelector('.lab-host-tabs')).toBeNull();
  expect(page.querySelector('.lab-host-page-head p')?.textContent).toContain('Uninstalled');
  expect(page.textContent).toContain('Nov 28, 2026');
  expect(page.textContent).toContain('Reinstall');
  expect(labels(page)).toContain('Remove computer');
  for (const word of ['Update', 'Rotate credential', 'Stop work', 'Check for updates']) expect(labels(page)).not.toContain(word);
  expect(page.textContent).not.toContain('Updates');
  expect(page.textContent).not.toContain('VS Code');
  await act(async () => { [...page.querySelectorAll('button')].find(item => item.textContent === 'Remove computer')!.click(); });
  await act(async () => { [...page.querySelectorAll('button')].find(item => item.textContent === 'Confirm remove')!.click(); });
  expect(revoke).toHaveBeenCalledWith('old');
});
