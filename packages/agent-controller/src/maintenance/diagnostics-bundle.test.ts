import { inflateRawSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DIAGNOSTICS_BUNDLE_MAX_BYTES, isDiagnosticsBundle, isMachineStatus } from '@orchardworks/agent-remote-protocol';
import { CONFIG_ALLOW_LIST, buildDiagnosticsBundle, reportConfig, scrubLogLines, type DiagnosticsSources } from './diagnostics-bundle.js';
import { readZip } from './zip.js';

const fixture = JSON.parse(readFileSync(new URL('../../../agent-remote-protocol/src/fixtures/host-maintenance.v1.json', import.meta.url), 'utf8'));
const incidents = JSON.parse(readFileSync(new URL('../../../agent-remote-protocol/src/fixtures/session-incident.v1.json', import.meta.url), 'utf8'));
const SECRETS = ['sk-ant-SECRET123', 'remote-key-SECRET', 'cookie-SECRET', 'password-SECRET', 'bearer-SECRET', 'env-SECRET', 'conversation-SECRET'];

/** A configuration as the Controller holds it, with a secret of every shape somewhere in it. */
const rawConfig = {
  controllerVersion: '0.3.30', platform: 'darwin', arch: 'arm64', nodeVersion: '22.11.0', relayUrl: 'https://user:password-SECRET@relay.example.com/ws/remote-host?token=bearer-SECRET', supervisor: 'launchd',
  launcherManaged: true, remoteUpdate: true, hostName: 'Mac mini',
  remoteKey: 'remote-key-SECRET', REMOTE_KEY: 'remote-key-SECRET', apiKey: 'sk-ant-SECRET123', token: 'bearer-SECRET', cookie: 'cookie-SECRET', password: 'password-SECRET',
  environment: { ANTHROPIC_API_KEY: 'env-SECRET', AGENT_HOST_REMOTE_KEY: 'remote-key-SECRET' }, env: { PATH: 'env-SECRET' }, connection: { serverUrl: 'x', remoteKey: 'remote-key-SECRET' },
  credential: 'bearer-SECRET', managementToken: 'bearer-SECRET', opencodePassword: 'password-SECRET', messages: [{ text: 'conversation-SECRET' }],
  providers: [{ providerId: 'claude', enabled: true, secret: 'sk-ant-SECRET123' }],
};

function sources(overrides: Partial<DiagnosticsSources> = {}): DiagnosticsSources {
  return {
    now: () => Date.UTC(2026, 11, 4, 10, 15, 0),
    controllerLog: async () => '{"timestamp":"2026-12-04T10:00:00Z","event":"connecting","connectionId":1}\n',
    relayLog: async () => '{"timestamp":"2026-12-04T10:00:01Z","event":"relay_closed","reason":"timeout"}\n',
    incidents: async () => [incidents.incident],
    status: async () => fixture.status,
    providers: async () => [{ providerId: 'claude', enabled: true, version: '2.1.0', path: '/usr/local/bin/claude', env: { K: 'env-SECRET' }, apiKey: 'sk-ant-SECRET123' } as never],
    config: async () => rawConfig,
    versions: async () => ({ controller: '0.3.30', node: '22.11.0', platform: 'darwin', arch: 'arm64', launcher: '0.3.30' }),
    ...overrides,
  };
}
const entries = async (bundle: Awaited<ReturnType<typeof buildDiagnosticsBundle>>) => new Map(readZip(bundle.zip).map(file => [file.name, file.data.toString('utf8')]));

describe('diagnostics bundle', () => {
  it('holds the program names of the status, which are the owner\'s own data, and no command line, argument or path of a program', async () => {
    const files = await entries(await buildDiagnosticsBundle(sources()));
    const text = files.get('host-status.json')!;
    expect(text).toContain('Google Chrome');
    expect(JSON.stringify(JSON.parse(text).programs)).not.toMatch(/command|argv|--|\/Applications/);
  });
  it('holds the log tails, incidents, host status, providers, allow-listed config and versions, and is a valid public bundle', async () => {
    const bundle = await buildDiagnosticsBundle(sources());
    const files = await entries(bundle);
    expect([...files.keys()].sort()).toEqual(['controller-config.json', 'controller.log', 'host-status.json', 'incidents.json', 'manifest.json', 'providers.json', 'relay-diagnostics.log', 'versions.json']);
    expect(isMachineStatus(JSON.parse(files.get('host-status.json')!))).toBe(true);
    expect(JSON.parse(files.get('providers.json')!)).toEqual([{ providerId: 'claude', enabled: true, version: '2.1.0', path: '/usr/local/bin/claude' }]);
    expect(JSON.parse(files.get('incidents.json')!)).toHaveLength(1);
    expect(bundle.filename).toBe('host-diagnostics-20261204T101500Z.zip');
    expect(isDiagnosticsBundle({ filename: bundle.filename, bytes: bundle.zip.length, zipBase64: bundle.zip.toString('base64'), shortened: bundle.shortened })).toBe(true);
  });

  it('cannot carry a secret-shaped field: the config is built from an allow-list and every other field is left out', async () => {
    const files = await entries(await buildDiagnosticsBundle(sources()));
    const everything = [...files.values()].join('\n');
    for (const secret of SECRETS) expect(everything).not.toContain(secret);
    const config = JSON.parse(files.get('controller-config.json')!);
    expect(Object.keys(config).every(key => key in CONFIG_ALLOW_LIST)).toBe(true);
    expect(config).toMatchObject({ controllerVersion: '0.3.30', supervisor: 'launchd', launcherManaged: true, relayOrigin: 'https://relay.example.com' });
  });
  it('reports only allow-listed fields, whatever names and nesting the source has', () => {
    const hostile: Record<string, unknown> = {};
    for (const name of ['password', 'secret', 'apiKey', 'token', 'cookie', 'authorization', 'remoteKey', 'AGENT_HOST_REMOTE_KEY', 'env', 'environment', 'connection', 'privateKey', 'x', '__proto__', 'constructor']) hostile[name] = { nested: 'env-SECRET', value: 'env-SECRET' };
    for (const name of Object.keys(CONFIG_ALLOW_LIST)) hostile[name] = hostile[name] ?? 'env-SECRET';
    const report = reportConfig({ ...hostile, relayUrl: 'https://relay.example.com/x' });
    expect(Object.keys(report).every(key => key in CONFIG_ALLOW_LIST)).toBe(true);
    // An allowed name holding a value of the wrong kind is dropped, not copied.
    expect(report).not.toHaveProperty('launcherManaged');
    expect(JSON.stringify(report)).not.toContain('SECRET');
  });
  it('drops a config that is not an object, and a field whose value is of another kind', () => {
    expect(reportConfig(undefined)).toEqual({});
    expect(reportConfig('remote-key-SECRET')).toEqual({});
    expect(reportConfig({ supervisor: 'cron', launcherManaged: 'yes', controllerVersion: 7 })).toEqual({});
  });

  it('keeps only the allow-listed fields of a log line, and drops lines that are not structured records', () => {
    const { text, dropped } = scrubLogLines([
      '{"timestamp":"2026-12-04T10:00:00Z","event":"connecting","connectionId":1,"authorization":"Bearer bearer-SECRET","env":{"K":"env-SECRET"},"message":"hello bearer-SECRET"}',
      'plain stderr line with remote-key-SECRET',
      '{"event":"x","reason":"token=bearer-SECRET and Cookie: cookie-SECRET"}',
      'not json {',
    ].join('\n'));
    expect(dropped).toBe(2);
    expect(JSON.parse(text.split('\n')[0]!)).toEqual({ timestamp: '2026-12-04T10:00:00Z', event: 'connecting', connectionId: 1 });
    for (const secret of SECRETS) expect(text).not.toContain(secret);
  });

  it('drops a field no list names even when its value looks harmless', () => {
    const { text } = scrubLogLines('{"event":"connecting","apiKey":"sk-ant-SECRET123","remoteKey":"remote-key-SECRET","unlisted":"fine","connectionId":1}');
    expect(JSON.parse(text)).toEqual({ event: 'connecting', connectionId: 1 });
  });
  it('holds incidents only in their public shape, never a record with an extra field', async () => {
    const bundle = await buildDiagnosticsBundle(sources({ incidents: async () => [incidents.incident, { ...incidents.incident, prompt: 'conversation-SECRET' }, 'x'] }));
    const files = await entries(bundle);
    expect(JSON.parse(files.get('incidents.json')!)).toHaveLength(1);
    expect(files.get('incidents.json')).not.toContain('conversation-SECRET');
  });

  it('stays within the size bound by shortening the log tails, and names what it shortened', async () => {
    const noise = (name: string) => Array.from({ length: 20_000 }, (_, index) => JSON.stringify({ timestamp: '2026-12-04T10:00:00Z', event: name, connectionId: index, reason: Array.from({ length: 6 }, () => Math.random().toString(16).slice(2, 12)).join('') })).join('\n');
    const bundle = await buildDiagnosticsBundle(sources({ controllerLog: async () => noise('connecting'), relayLog: async () => noise('relay') }), { maxBytes: 60_000 });
    expect(bundle.zip.length).toBeLessThanOrEqual(60_000);
    expect(bundle.shortened).toEqual(expect.arrayContaining(['controller.log']));
    expect(JSON.parse((await entries(bundle)).get('manifest.json')!).shortened).toEqual(bundle.shortened);
  });
  it('is never larger than the public bound, even when the logs are enormous', async () => {
    const lines = Array.from({ length: 60_000 }, (_, index) => JSON.stringify({ event: 'e', connectionId: index, reason: Array.from({ length: 6 }, () => Math.random().toString(16).slice(2, 12)).join('') })).join('\n');
    const bundle = await buildDiagnosticsBundle(sources({ controllerLog: async () => lines, relayLog: async () => lines }));
    expect(bundle.zip.length).toBeLessThanOrEqual(DIAGNOSTICS_BUNDLE_MAX_BYTES);
  });
  it('writes a readable zip: each file inflates to what was put in', async () => {
    const { zip } = await buildDiagnosticsBundle(sources());
    expect(zip.subarray(0, 4).toString('hex')).toBe('504b0304');
    const [first] = readZip(zip);
    expect(inflateRawSync(first!.raw).toString('utf8')).toBe(first!.data.toString('utf8'));
  });
});
