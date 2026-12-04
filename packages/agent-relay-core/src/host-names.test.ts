import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { emptyRelayState, validateRelayState } from './state.js';
import { hostSessionFixture, registration } from './test-utils/fake-host-link.js';

const auth = { origin: 'https://relay.example', issuer: 'https://issuer.example', secret: 'test-secret' };
const savedState = (host: Record<string, unknown> = {}) => ({
  ...emptyRelayState(auth),
  tenants: [{ subject: 'owner', namespace: createHash('sha256').update(JSON.stringify([auth.issuer, 'owner'])).digest('hex'), broker: {
    keys: [], bindings: [], creations: [],
    hosts: [{ id: 'host', installationId: 'machine', name: 'Machine', providers: [], legacyDsh: false, ...host }],
  } }],
});

describe('the name a person gave a Host in saved state', () => {
  it('accepts a Host without one, which is every Host saved before names, and a Host with one', () => {
    expect(() => validateRelayState(savedState(), auth)).not.toThrow();
    expect(() => validateRelayState(savedState({ customName: 'Main Mac' }), auth)).not.toThrow();
  });
  it.each([['empty text', ''], ['a number', 3], ['null', null], ['text over 64 characters', 'x'.repeat(65)]])('rejects %s', (_label, value) => {
    expect(() => validateRelayState(savedState({ customName: value }), auth)).toThrow();
  });
});

describe('the Host list with a name', () => {
  it('shows the machine-reported name until a name is set, then the set name with the machine name beside it', async () => {
    const run = hostSessionFixture();
    await run.connect();
    expect(run.views.visibleHosts()[0]).toMatchObject({ name: 'Machine' });
    expect(run.views.visibleHosts()[0]).not.toHaveProperty('nameSet');
    run.host()!.customName = 'Main Mac';
    expect(run.views.visibleHosts()[0]).toMatchObject({ name: 'Main Mac', machineName: 'Machine', nameSet: true });
  });

  it('keeps the set name when the Controller registers again with another machine name, and follows the machine name', async () => {
    const run = hostSessionFixture();
    await run.connect();
    run.host()!.customName = 'Main Mac';
    const again = await run.connect({ register: false });
    await again.receive({ ...registration(), name: 'Machine renamed in the OS' });
    expect(run.host()).toMatchObject({ name: 'Machine renamed in the OS', customName: 'Main Mac' });
    expect(run.views.visibleHosts()[0]).toMatchObject({ name: 'Main Mac', machineName: 'Machine renamed in the OS' });
  });
});
