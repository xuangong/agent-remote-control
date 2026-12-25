import { expect, it, vi } from 'vitest';
import { confirmEnrollment } from './gateway-device-trust.js';

const enrollment = {
  version: 'arc-device-v2', origin: 'https://relay.example', namespace: 'issuer', subject: 'alice@example.org',
  grant: { id: 'grant', hostId: 'computer', installationId: 'install-1', publicKey: 'B' + 'A'.repeat(86) + '=',
    createdAt: 1, scope: 'controller-update' },
  nonce: '1234567890', connectionId: 'first', expiresAt: 100, action: 'enroll',
} as const;

it('denies enrollment without a Linux display or Windows system root', async () => {
  const run = vi.fn(async () => ({ stdout: 'approved' }));
  for (const platform of ['linux', 'win32'] as const) {
    expect(await confirmEnrollment(enrollment, { platform, env: {}, run })).toBe(false);
  }
  expect(run).not.toHaveBeenCalled();
});

it.each(['DISPLAY', 'WAYLAND_DISPLAY'])('requires a successful Zenity answer on %s', async variable => {
  const env = { [variable]: 'display' };
  const desktop = { platform: 'linux' as const, env };
  expect(await confirmEnrollment(enrollment, { ...desktop, run: async () => { throw Error('dialog unavailable or canceled'); } })).toBe(false);
  const run = vi.fn(async () => ({ stdout: '' }));
  expect(await confirmEnrollment(enrollment, { ...desktop, run })).toBe(true);
  expect(run).toHaveBeenCalledWith('/usr/bin/zenity', expect.arrayContaining(['--default-cancel', '--no-markup',
    expect.stringContaining('Code: 12345678')]), { timeout: 22000 });
});

it('requires explicit Windows consent and passes account and target as data', async () => {
  const desktop = { platform: 'win32' as const, env: { SystemRoot: 'C:\\Windows' } };
  for (const stdout of ['', 'No', 'approved\nerror']) {
    expect(await confirmEnrollment(enrollment, { ...desktop, run: async () => ({ stdout }) })).toBe(false);
  }
  expect(await confirmEnrollment(enrollment, { ...desktop, run: async () => { throw Error('no desktop'); } })).toBe(false);
  let message = '';
  expect(await confirmEnrollment(enrollment, { ...desktop, run: async (_, args, options) => {
    message = options.env?.ARC_TRUST_PROMPT ?? '';
    expect(args.join(' ')).not.toContain('alice');
    return { stdout: 'approved\r\n' };
  } })).toBe(true);
  for (const detail of ['alice%40example.org', 'computer', 'install-1', '12345678', 'official Controller updates', enrollment.origin])
    expect(message).toContain(detail);
});
