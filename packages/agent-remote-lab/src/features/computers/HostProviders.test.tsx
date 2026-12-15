import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import type { HostProviderCandidates, HostProviderSettings } from '@orchardworks/agent-remote-protocol';
import { LocaleContext } from '@orchardworks/agent-client-web/react';
import { errorWords, translator } from '@orchardworks/agent-client';
import { render } from '../../test/setup.js';
import { providerReasonWords } from '../../kernel/provider-reasons.js';
import { HostProviders } from './HostProviders.js';
import { readHostReport, saveHostProviders } from './host-report.js';
import type { HostPairingService, RemoteHost } from '../../kernel/remote-host.js';
const host: RemoteHost = { id: 'host', name: 'Desktop', online: true, managed: true, access: 'owner', providerManagement: true };
const initial: HostProviderSettings = { revision: 'one', providers: [
  { providerId: 'codex', displayName: 'Codex', state: 'enabled' },
  { providerId: 'claude', displayName: 'Claude Code', state: 'unavailable', reason: 'Not installed.' },
] };
function fixture() {
  let state = structuredClone(initial);
  const providerSettings = vi.fn<NonNullable<HostPairingService['providerSettings']>>(async (_host, input) => {
    if (input && !('refresh' in input)) state = { revision: 'two', providers: state.providers.map(provider => provider.providerId === input.providerId ? { ...provider, state: input.enabled ? 'enabled' : 'disabled' } : provider) };
    return structuredClone(state);
  });
  return { providerSettings, hosts: async () => ({ hosts: [host] }), pair: vi.fn() };
}
afterEach(() => localStorage.clear());
const toggle = (container: Element, name: string) => [...container.querySelectorAll<HTMLButtonElement>('[role="switch"]')].find(element => element.textContent === name)!;
/** Opens every "Actual path" line, which a page keeps closed until it is asked for. */
const showPaths = (container: Element) => act(async () => container.querySelectorAll<HTMLButtonElement>('.orchard-disclosure-button').forEach(button => button.click()));
it('shows detection separately from opt-out and sends a revision-checked preference', async () => {
  const service = fixture(); const container = await render(<HostProviders host={host} service={service} visible />);
  const codex = toggle(container, 'Automatically enable Codex');
  expect(codex.getAttribute('aria-checked')).toBe('true');
  expect(toggle(container, 'Automatically enable Claude Code').getAttribute('aria-checked')).toBe('true');
  expect(container.textContent).toContain('Not available');
  await act(async () => codex.click());
  expect(service.providerSettings).toHaveBeenLastCalledWith('host', { providerId: 'codex', enabled: false, revision: 'one' });
  expect(toggle(container, 'Automatically enable Codex').getAttribute('aria-checked')).toBe('false');
});
it('reconciles an uncertain write without submitting it twice', async () => {
  const service = fixture(); const container = await render(<HostProviders host={host} service={service} visible />);
  service.providerSettings.mockRejectedValueOnce(new Error('Connection lost'));
  await act(async () => container.querySelector<HTMLButtonElement>('[role="switch"]')!.click());
  expect(service.providerSettings.mock.calls.filter(([, input]) => input && !('refresh' in input))).toHaveLength(1);
  expect(service.providerSettings).toHaveBeenLastCalledWith('host');
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('Connection lost');
});
it('does not read hidden settings or expose owner controls to shared users', async () => {
  const service = fixture();
  await render(<HostProviders host={host} service={service} visible={false} />); expect(service.providerSettings).not.toHaveBeenCalled();
  const shared = await render(<HostProviders host={{ ...host, access: 'shared' }} service={service} visible />);
  expect(shared.querySelector('[role="switch"]')).toBeNull(); expect(service.providerSettings).not.toHaveBeenCalled();
});

const choosing: RemoteHost = { ...host, providerExecutables: true };
const detail: HostProviderSettings = { revision: 'one', providers: [
  { providerId: 'codex', displayName: 'Codex', state: 'enabled', executable: { source: 'automatic', path: 'C:\\Tools\\codex.exe', version: '0.148.1' } },
  { providerId: 'claude', displayName: 'Claude Code', state: 'unavailable', reason: 'The Host could not run it.', reasonCode: 'version_too_old', reasonData: { found: '2.1.1', minimum: '2.1.247' },
    executable: { source: 'setting', configuredPath: 'C:\\Old\\claude.exe' } },
  { providerId: 'pi', displayName: 'pi', state: 'unavailable', reason: 'Not found.', reasonCode: 'not_found', reasonData: { searched: 14 }, executable: { source: 'environment', configuredPath: 'D:\\pi.exe' } },
  { providerId: 'copilot', displayName: 'GitHub Copilot', state: 'unavailable', reason: 'Raw Host words.' },
] };
const candidates: HostProviderCandidates = { providerId: 'claude', candidates: [
  { path: 'C:\\Tools\\claude.exe', source: 'path', version: '2.1.250', current: true },
  { path: 'C:\\Users\\a\\AppData\\Roaming\\npm\\claude.cmd', source: 'known', reasonCode: 'shim_entry_missing' },
] };
function chooser(rejection?: unknown) {
  const providerExecutable = vi.fn<NonNullable<HostPairingService['providerExecutable']>>(async (_host, input) => {
    if (rejection) throw rejection;
    return { revision: 'two', providers: detail.providers.map(provider => provider.providerId === input.providerId ? { ...provider, state: 'enabled' as const, reason: undefined, reasonCode: undefined, reasonData: undefined, executable: { source: input.path === null ? 'automatic' as const : 'setting' as const, ...(input.path ? { configuredPath: input.path, path: input.path, version: '2.1.250' } : {}) } } : provider) };
  });
  const providerCandidates = vi.fn<NonNullable<HostPairingService['providerCandidates']>>(async () => structuredClone(candidates));
  return { providerSettings: vi.fn(async () => structuredClone(detail)), providerCandidates, providerExecutable, hosts: async () => ({ hosts: [choosing] }), pair: vi.fn() };
}
const click = (container: Element, label: string) => act(async () => [...container.querySelectorAll<HTMLElement>('[aria-label]')].find(element => element.getAttribute('aria-label') === label)!.click());
function typeInto(field: HTMLInputElement, value: string) {
  return act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value); field.dispatchEvent(new Event('input', { bubbles: true })); });
}

it('says why a coding agent is unavailable from the Host\'s facts, and which program runs and who chose it', async () => {
  const container = await render(<HostProviders host={choosing} service={chooser()} visible />);
  await showPaths(container);
  const text = container.textContent!;
  expect(text).toContain('Running C:\\Tools\\codex.exe, version 0.148.1');
  expect(text).toContain('Found automatically');
  expect(text).toContain('Version 2.1.1 is installed; version 2.1.247 or newer is needed.');
  expect(text).toContain('Configured: C:\\Old\\claude.exe');
  expect(text).toContain('Chosen here');
  expect(text).not.toMatch(/restart/i);
  expect(text).toContain('Not found. 14 folders on this computer\'s PATH were searched.');
  expect(text).toContain('Set by an environment variable on the computer');
  expect(text).toContain('Raw Host words.');
  expect(text).not.toContain('The Host could not run it.');
});

it('has the same words for every reason in English and in Chinese', () => {
  const en = translator('en'), zh = translator('zh');
  const reasons = [['not_found', { searched: 3 }], ['shim_entry_missing', {}], ['version_too_old', { found: '1', minimum: '2' }], ['version_check_failed', { timeoutSeconds: 15 }],
    ['version_check_failed', { exitCode: 1 }], ['version_check_failed', {}], ['codex_daemon', {}], ['not_absolute', {}], ['not_a_file', {}], ['runtime_preparing', {}]] as const;
  for (const [code, data] of reasons) {
    const words = providerReasonWords(code, data)!;
    expect(words, code).toBeDefined();
    expect(en(words.key, words.params)).not.toMatch(/\{|hosts\./);
    expect(zh(words.key, words.params)).not.toMatch(/\{|hosts\./);
    expect(zh(words.key, words.params)).not.toBe(en(words.key, words.params));
  }
  expect(providerReasonWords('not_found')).toBeUndefined();
  // A runtime that could not be prepared shows the Host's own text: npm's error and when it tries again.
  expect(providerReasonWords('runtime_failed')).toBeUndefined();
  expect(errorWords(Object.assign(new Error('x'), { messageKey: 'hosts.providers.reason.notAFile' }), zh)).toBe('这个路径上没有文件。');
});

it('does not offer the choice to a Host that cannot take it', async () => {
  const container = await render(<HostProviders host={host} service={chooser()} visible />);
  await showPaths(container);
  expect(container.querySelector('[aria-label^="Choose the program"]')).toBeNull();
  expect(container.textContent).toContain('Running C:\\Tools\\codex.exe');
});

it('lists what the Host found and saves the one picked, with the revision it read', async () => {
  const service = chooser();
  const container = await render(<HostProviders host={choosing} service={service} visible />);
  await click(container, 'Choose the program for Claude Code');
  expect(service.providerCandidates).toHaveBeenCalledWith('host', 'claude');
  const text = container.textContent!;
  expect(text).toContain('C:\\Tools\\claude.exe'); expect(text).toContain('Version 2.1.250'); expect(text).toContain('In use'); expect(text).toContain('On the PATH');
  expect(text).toContain('Common install folder');
  expect(text).toContain('The launcher was found, but the npm package it starts is not installed beside it.');
  await click(container, 'Use C:\\Tools\\claude.exe');
  expect(service.providerExecutable).toHaveBeenCalledWith('host', { providerId: 'claude', path: 'C:\\Tools\\claude.exe', revision: 'one' });
  expect(container.querySelector('[aria-label^="Use C:"]')).toBeNull();
  await showPaths(container);
  expect(container.textContent).toContain('Running C:\\Tools\\claude.exe, version 2.1.250');
});

it('goes back to automatic with no path', async () => {
  const service = chooser();
  const container = await render(<HostProviders host={choosing} service={service} visible />);
  await click(container, 'Choose the program for Claude Code');
  await click(container, 'Use automatic for Claude Code');
  expect(service.providerExecutable).toHaveBeenCalledWith('host', { providerId: 'claude', path: null, revision: 'one' });
});

it('sends a typed path and says in the reader\'s words why the Host refused it, leaving the picker open', async () => {
  const refusal = Object.assign(new Error('too old'), { code: 'version_too_old', status: 422, messageKey: 'hosts.providers.reason.versionTooOld', messageParams: { found: '2.1.1', minimum: '2.1.247' } });
  const service = chooser(refusal);
  const container = await render(<HostProviders host={choosing} service={service} visible />);
  await click(container, 'Choose the program for Claude Code');
  const field = container.querySelector<HTMLInputElement>('input[type="text"]')!;
  await typeInto(field, 'C:\\Old\\claude.exe');
  await act(async () => [...container.querySelectorAll('button')].find(button => button.textContent === 'Use this path')!.click());
  expect(service.providerExecutable).toHaveBeenCalledWith('host', { providerId: 'claude', path: 'C:\\Old\\claude.exe', revision: 'one' });
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('Version 2.1.1 is installed; version 2.1.247 or newer is needed.');
  expect(container.querySelector<HTMLInputElement>('input[type="text"]')!.value).toBe('C:\\Old\\claude.exe');
});

it('asks for a new sign-in when the Relay wants a recent one for the choice', async () => {
  const service = chooser(Object.assign(new Error('A recent sign-in is required.'), { code: 'reauthentication_required', status: 403 }));
  const container = await render(<HostProviders host={choosing} service={service} visible />);
  await click(container, 'Choose the program for Claude Code');
  await click(container, 'Use automatic for Claude Code');
  expect(container.querySelector('.lab-reauthentication')).not.toBeNull();
});

it('says that the programs could not be listed, and offers the typed path still', async () => {
  const service = chooser(); service.providerCandidates.mockRejectedValueOnce(new Error('offline'));
  const container = await render(<HostProviders host={choosing} service={service} visible />);
  await click(container, 'Choose the program for Claude Code');
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('offline');
  expect(container.querySelector('input[type="text"]')).not.toBeNull();
});

it('reads the picker in Chinese', async () => {
  const service = chooser();
  const container = await render(<LocaleContext.Provider value="zh"><HostProviders host={choosing} service={service} visible /></LocaleContext.Provider>);
  expect(container.textContent).toContain('已安装的是 2.1.1 版，需要 2.1.247 或更新的版本。');
  await showPaths(container);
  expect(container.textContent).toContain('已配置：C:\\Old\\claude.exe');
  await click(container, '为 Claude Code 选择程序');
  expect(container.textContent).toContain('正在使用');
  expect(container.textContent).toContain('常见安装位置');
  expect([...container.querySelectorAll('button')].some(button => button.textContent === '使用这个路径')).toBe(true);
});

it('records the settings it reads, and shows the recorded ones with no switch to change while the computer is offline', async () => {
  const container = await render(<HostProviders host={host} service={fixture()} visible />);
  expect(readHostReport('host').providers?.settings).toEqual(initial);
  const stored: HostProviderSettings = { revision: 'old', providers: [{ providerId: 'codex', displayName: 'Codex', state: 'disabled' }] };
  localStorage.clear(); saveHostProviders('host', stored, 5);
  const service = fixture();
  const offline = await render(<HostProviders host={{ ...host, online: false }} service={service} visible />);
  expect(service.providerSettings).not.toHaveBeenCalled();
  expect(toggle(offline, 'Automatically enable Codex').getAttribute('aria-checked')).toBe('false');
  expect(toggle(offline, 'Automatically enable Codex').disabled).toBe(true);
  // Each value says it is a record, with when this device read it.
  expect(offline.querySelector('.lab-host-recorded')?.textContent).toMatch(/^Recorded .*(1969|1970).*, before it went offline$/);
  expect(container.querySelector('.lab-host-recorded')).toBeNull();
  expect(container.querySelector('[role="switch"]')).not.toBeNull();
});

it('shows Copilot as preparing while its Host prepares the runtime, and the Host\'s cause when that failed', async () => {
  const settings: HostProviderSettings = { revision: 'one', providers: [
    { providerId: 'copilot', displayName: 'GitHub Copilot', state: 'unavailable', reasonCode: 'runtime_preparing', reason: 'GitHub Copilot is being prepared.' },
    { providerId: 'pi', displayName: 'pi', state: 'unavailable', reasonCode: 'runtime_failed', reason: 'Runtime could not be prepared: npm error code ETIMEDOUT.' },
  ] };
  const service = { providerSettings: vi.fn(async () => structuredClone(settings)), hosts: async () => ({ hosts: [host] }), pair: vi.fn() };
  const container = await render(<HostProviders host={host} service={service as unknown as HostPairingService} visible />);
  await act(async () => {});
  expect(container.textContent).toContain('Preparing: this computer is downloading Copilot');
  expect(container.textContent).toContain('npm error code ETIMEDOUT');
});
