import { beforeEach, expect, it } from 'vitest';
import type { HostProviderSettings, HostStatus } from '@orchardworks/agent-remote-protocol';
import { clearHostReport, readHostReport, saveHostProviders, saveHostStatus } from './host-report.js';

const status: HostStatus = { sampledAt: 1_000, sessions: { running: 1, waiting: 0, idle: 2, failed: 0 }, cpu: { cores: 8, usage: 0.25 }, memory: { total: 16, used: 8 } };
const providers: HostProviderSettings = { revision: 'one', providers: [{ providerId: 'codex', displayName: 'Codex', state: 'enabled', executable: { source: 'automatic', path: '/bin/codex', version: '0.148.1' } }] };

beforeEach(() => localStorage.clear());

it('keeps the last status and the last provider settings of a computer, each with its own time, and returns nothing for a computer never seen', () => {
  expect(readHostReport('h1')).toEqual({});
  saveHostStatus('h1', status);
  saveHostProviders('h1', providers, 2_000);
  expect(readHostReport('h1')).toEqual({ status, providers: { settings: providers, at: 2_000 } });
  expect(readHostReport('h2')).toEqual({});
});

it('saving one part leaves the other, and a newer report replaces an older one', () => {
  saveHostProviders('h1', providers, 2_000);
  saveHostStatus('h1', status);
  saveHostStatus('h1', { ...status, sampledAt: 3_000 });
  expect(readHostReport('h1').providers?.at).toBe(2_000);
  expect(readHostReport('h1').status?.sampledAt).toBe(3_000);
});

it('does not replace a newer sample with an older one that arrived late', () => {
  saveHostStatus('h1', { ...status, sampledAt: 3_000 });
  saveHostStatus('h1', status);
  expect(readHostReport('h1').status?.sampledAt).toBe(3_000);
});

it('drops a stored part that is not a report, and every part when the entry is not JSON', () => {
  localStorage.setItem('agent-remote-host-report:h1', JSON.stringify({ status: { sampledAt: 'now' }, providers: { settings: providers, at: 5 } }));
  expect(readHostReport('h1')).toEqual({ providers: { settings: providers, at: 5 } });
  localStorage.setItem('agent-remote-host-report:h1', 'not json');
  expect(readHostReport('h1')).toEqual({});
});

it('forgets a computer', () => {
  saveHostStatus('h1', status);
  clearHostReport('h1');
  expect(readHostReport('h1')).toEqual({});
  expect(localStorage.getItem('agent-remote-host-report:h1')).toBeNull();
});
