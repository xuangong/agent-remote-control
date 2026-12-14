import { expect, it } from 'vitest';
import { decodeRemoteHostUplinkMessage, encodeRemoteHostUplinkMessage } from './remote-host-uplink.js';
const registration = { uplinkVersion: 2, type: 'register', installationId: 'host', name: 'Host', providers: [] };
const environment = { detectedAt: 1234, os: { platform: 'linux', name: 'Ubuntu', arch: 'x64', release: '6.8' },
  wsl: false, container: true, shell: { name: 'bash', source: 'account' }, shells: [], browsers: [{ id: 'chromium', name: 'Chromium', status: 'found' }], vscode: { status: 'not-found' } };
it('round trips optional environment descriptions while accepting existing Hosts', () => {
  expect(decodeRemoteHostUplinkMessage(JSON.stringify(registration)).status).toBe('ok');
  const decoded = decodeRemoteHostUplinkMessage(JSON.stringify({ ...registration, environment }));
  expect(decoded.status).toBe('ok');
  if (decoded.status === 'ok') expect(encodeRemoteHostUplinkMessage(decoded.value)).toEqual({ status: 'ok', json: JSON.stringify({ ...registration, environment }) });
});
it('rejects unbounded, malformed and unexpected environment fields', () => {
  for (const invalid of [{ ...environment, env: { SECRET: 'no' } }, { ...environment, browsers: Array(65).fill(environment.browsers[0]) },
    { ...environment, detectedAt: -1 }]) {
    expect(decodeRemoteHostUplinkMessage(JSON.stringify({ ...registration, environment: invalid })).status).toBe('rejected');
  }
});
it('reads a detection status a later Controller adds as unknown, and never writes one', () => {
  const later = { ...registration, environment: { ...environment, vscode: { status: 'available' } } };
  expect(decodeRemoteHostUplinkMessage(JSON.stringify(later))).toEqual({ status: 'ok', value: { ...registration, environment: { ...environment, vscode: { status: 'unknown' } } } });
  expect(encodeRemoteHostUplinkMessage(later as never).status).toBe('rejected');
});
it('round trips the processor, full operating system version and Node version, and still accepts a Controller without them', () => {
  const described = { ...environment, os: { ...environment.os, version: 'Darwin Kernel Version 25.1.0: Mon Oct 6 2025; root:xnu-12377.41.6~2/RELEASE_ARM64_T6041' }, cpuModel: 'Apple M4 Pro', node: 'v22.12.0' };
  const decoded = decodeRemoteHostUplinkMessage(JSON.stringify({ ...registration, environment: described }));
  expect(decoded.status).toBe('ok');
  if (decoded.status === 'ok') expect(encodeRemoteHostUplinkMessage(decoded.value)).toEqual({ status: 'ok', json: JSON.stringify({ ...registration, environment: described }) });
  expect(decodeRemoteHostUplinkMessage(JSON.stringify({ ...registration, environment: { ...described, cpuModel: 'a\nb' } })).status).toBe('rejected');
  expect(decodeRemoteHostUplinkMessage(JSON.stringify({ ...registration, environment: { ...described, node: 22 } })).status).toBe('rejected');
});
