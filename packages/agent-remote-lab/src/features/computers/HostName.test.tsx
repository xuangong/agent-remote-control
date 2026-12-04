import { act } from 'react';
import { expect, it, vi } from 'vitest';
import { render } from '../../test/setup.js';
import type { RemoteHost } from '../../kernel/remote-host.js';
import { DirectoryError } from '../../kernel/directory-client.js';
import { HostName } from './HostName.js';

const host: RemoteHost = { id: 'h1', name: 'homelab', online: true, access: 'owner' };
const named: RemoteHost = { ...host, name: 'Main Mac', machineName: 'homelab', nameSet: true };
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
const type = async (input: HTMLInputElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});
const press = (input: HTMLElement, key: string) => act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })); });
const button = (container: HTMLElement, name: string) => [...container.querySelectorAll('button')].find(item => item.textContent === name || item.getAttribute('aria-label') === name) as HTMLButtonElement;

it('shows the name, and for a name the owner set also the name the computer reports', async () => {
  const container = await render(<HostName host={named} setName={vi.fn()} onSaved={vi.fn()} />);
  expect(container.textContent).toContain('Main Mac');
  expect(container.textContent).toContain('Reported by the computer: homelab');
  const plain = await render(<HostName host={host} setName={vi.fn()} onSaved={vi.fn()} />);
  expect(plain.textContent).not.toContain('Reported by the computer');
});

it('edits in place: Enter saves the cleaned name and refreshes the list, Escape leaves the name alone', async () => {
  const setName = vi.fn(async () => ({ name: 'Main Mac', machineName: 'homelab', nameSet: true })), onSaved = vi.fn();
  const container = await render(<HostName host={host} setName={setName} onSaved={onSaved} />);
  await act(async () => button(container, 'Rename').click());
  const input = container.querySelector('input')!;
  expect(input.value).toBe('homelab');
  await type(input, '  Main   Mac ');
  await press(input, 'Escape');
  expect(container.querySelector('input')).toBeNull();
  expect(setName).not.toHaveBeenCalled();
  await act(async () => button(container, 'Rename').click());
  await type(container.querySelector('input')!, '  Main   Mac ');
  await press(container.querySelector('input')!, 'Enter'); await settle();
  expect(setName).toHaveBeenCalledWith('h1', 'Main Mac');
  expect(onSaved).toHaveBeenCalledTimes(1);
  expect(container.querySelector('input')).toBeNull();
});

it('goes back to the name the computer reports', async () => {
  const setName = vi.fn(async () => ({ name: 'homelab', nameSet: false })), onSaved = vi.fn();
  const container = await render(<HostName host={named} setName={setName} onSaved={onSaved} />);
  await act(async () => button(container, "Use the computer's name").click()); await settle();
  expect(setName).toHaveBeenCalledWith('h1', null);
  expect(onSaved).toHaveBeenCalled();
});

it('refuses an empty or over-long name without asking the Relay, and says why a failed save failed', async () => {
  const setName = vi.fn(async () => { throw new DirectoryError('no', 'owner_required', 403); });
  const container = await render(<HostName host={host} setName={setName} onSaved={vi.fn()} />);
  await act(async () => button(container, 'Rename').click());
  const input = () => container.querySelector('input')!;
  await type(input(), '   '); await press(input(), 'Enter');
  expect(container.querySelector('[role="alert"]')?.textContent).toBe('Use 1 to 64 characters.');
  await type(input(), 'x'.repeat(65)); await press(input(), 'Enter');
  expect(setName).not.toHaveBeenCalled();
  await type(input(), 'Fine'); await press(input(), 'Enter'); await settle();
  expect(container.querySelector('[role="alert"]')?.textContent).toBe('Only the owner of this computer can rename it.');
  expect(input()).not.toBeNull();
});

it('offers a recipient the name to read and no way to change it', async () => {
  const container = await render(<HostName host={{ ...host, access: 'shared' }} setName={vi.fn()} onSaved={vi.fn()} />);
  expect(container.textContent).toContain('homelab');
  expect(container.querySelector('button')).toBeNull();
});
