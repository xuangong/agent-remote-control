import { expect, it, vi } from 'vitest';
import type { AgentHostProviderRegistration } from './host.js';
import { createSwappableRegistration } from './provider-swap.js';

/** A registration whose sessions are plain objects with a dispose; `label` says which program it runs. */
function fake(label: string) {
  const sessions: Array<{ label: string; dispose: ReturnType<typeof vi.fn> }> = [];
  const session = () => { const value = { label, dispose: vi.fn(async () => undefined) }; sessions.push(value); return value; };
  const directory = {
    providerId: 'claude', list: () => [], workspaces: () => [],
    create: vi.fn(async () => `${label}-new`),
    open: vi.fn(async () => session()),
    requiresController: vi.fn((id: string) => id.startsWith(label)),
    setSessionHostAccess: vi.fn(), setSourceBindingReader: vi.fn(),
    close: vi.fn(async () => undefined),
  };
  const adapter = { descriptor: { providerId: 'claude', displayName: 'Claude Code' }, createSession: vi.fn(async () => session()), resumeSession: vi.fn(async () => session()) };
  const registration = { adapter, directory, nativeExecutable: `/bin/${label}`, nativeVersion: label } as unknown as AgentHostProviderRegistration;
  return { registration, directory, adapter, sessions };
}

it('starts new sessions on the new registration and keeps a running one on the old until it ends', async () => {
  const old = fake('old'), next = fake('next');
  const swap = createSwappableRegistration(old.registration);
  const running = await swap.registration.directory.open('old-1') as unknown as { label: string; dispose(): Promise<void> };
  swap.replace(next.registration);
  expect(swap.registration.nativeExecutable).toBe('/bin/next');
  expect(await swap.registration.directory.create({} as never)).toBe('next-new');
  expect((await swap.registration.directory.open('next-1') as unknown as { label: string }).label).toBe('next');
  expect(old.directory.close).not.toHaveBeenCalled();
  expect(swap.generations).toBe(2);
  await running.dispose();
  expect(old.directory.close).toHaveBeenCalledTimes(1);
  expect(swap.generations).toBe(1);
  expect(next.directory.close).not.toHaveBeenCalled();
});

it('asks the generation that runs a session about that session, and the newest about everything else', async () => {
  const old = fake('old'), next = fake('next');
  const swap = createSwappableRegistration(old.registration);
  await swap.registration.directory.open('old-1');
  swap.replace(next.registration);
  expect(swap.registration.directory.requiresController?.('old-1')).toBe(true);
  expect(old.directory.requiresController).toHaveBeenCalledWith('old-1');
  expect(swap.registration.directory.requiresController?.('other')).toBe(false);
  expect(next.directory.requiresController).toHaveBeenCalledWith('other');
});

it('closes the old registration at once when nothing runs on it', async () => {
  const old = fake('old'), next = fake('next');
  const swap = createSwappableRegistration(old.registration);
  const session = await swap.registration.directory.open('old-1') as unknown as { dispose(): Promise<void> };
  await session.dispose();
  swap.replace(next.registration);
  await vi.waitFor(() => expect(old.directory.close).toHaveBeenCalledTimes(1));
  expect(swap.generations).toBe(1);
});

it('counts sessions the adapter starts and resumes as running on the registration that served them', async () => {
  const old = fake('old'), next = fake('next');
  const swap = createSwappableRegistration(old.registration);
  const resumed = await swap.registration.adapter.resumeSession({ providerId: 'claude', sessionId: 'old-2' } as never) as unknown as { dispose(): Promise<void> };
  swap.replace(next.registration);
  expect(old.directory.close).not.toHaveBeenCalled();
  await resumed.dispose();
  expect(old.directory.close).toHaveBeenCalledTimes(1);
});

it('gives the new registration the hooks the Host set on the first, and later hooks go to every open one', async () => {
  const old = fake('old'), next = fake('next');
  const swap = createSwappableRegistration(old.registration);
  const access = { source: 'access' } as never;
  swap.registration.directory.setSessionHostAccess?.(access);
  await swap.registration.directory.open('old-1');
  swap.replace(next.registration);
  expect(next.directory.setSessionHostAccess).toHaveBeenCalledWith(access);
  const reader = vi.fn() as never;
  swap.registration.directory.setSourceBindingReader?.(reader);
  expect(old.directory.setSourceBindingReader).toHaveBeenCalledWith(reader);
  expect(next.directory.setSourceBindingReader).toHaveBeenCalledWith(reader);
});

it('closes every generation when the Host closes the directory, and ignores a second close', async () => {
  const old = fake('old'), next = fake('next');
  const swap = createSwappableRegistration(old.registration);
  await swap.registration.directory.open('old-1');
  swap.replace(next.registration);
  await swap.registration.directory.close();
  await swap.registration.directory.close();
  expect(old.directory.close).toHaveBeenCalledTimes(1);
  expect(next.directory.close).toHaveBeenCalledTimes(1);
});

it('is the same registration object, with the same adapter and directory, through every replacement', () => {
  const swap = createSwappableRegistration(fake('old').registration);
  const { registration } = swap, { adapter, directory } = registration;
  swap.replace(fake('next').registration);
  expect(swap.registration).toBe(registration);
  expect(registration.adapter).toBe(adapter);
  expect(registration.directory).toBe(directory);
});

it('offers an optional session method only when the provider has it, so the Host can test for it', () => {
  const { registration } = createSwappableRegistration(fake('old').registration);
  const directory = registration.directory as unknown as Record<string, unknown>;
  expect(typeof directory.requiresController).toBe('function');
  expect(directory.checkDivergence).toBeUndefined();
  expect(directory.divergedAt).toBeUndefined();
});
