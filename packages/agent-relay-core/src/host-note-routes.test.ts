import { describe, expect, it } from 'vitest';
import { HOST_NOTE_LIMIT } from '@orchardworks/agent-remote-protocol';
import { createAccess } from './access.js';
import { createBrokerState } from './broker-state.js';
import { createHostNoteRoutes } from './host-note-routes.js';
import { createHostNotes } from './host-notes.js';
import { createHostViews } from './host-views.js';

// A Relay with an owner and one person the Host is lent to; the routes, the access rules and the store are real.
function relay() {
  const brokerState = createBrokerState({ initialState: undefined, now: () => 5000, keepsAssociations: false, keepsSharing: true });
  brokerState.hosts.set('h1', { id: 'h1', installationId: 'inst', name: 'Machine', providers: [], legacyDsh: false, generation: 1, pending: new Map(), streams: new Map() });
  const access = createAccess({ state: brokerState, ownerSubject: 'owner' });
  const notes = createHostNotes({ brokerState, now: () => 5000 });
  const route = createHostNoteRoutes({ access, brokerState, notes });
  const lend = () => { (brokerState.sharing as any).allowed = (hostId: string, subject: string) => hostId === 'h1' && subject === 'guest'; };
  const call = async (method: string, path: string, body?: unknown, subject?: string) => {
    const request = new Request(`https://relay.example${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const response = await route(request, {}, new URL(request.url), subject);
    return response && { status: response.status, body: await response.json() as any };
  };
  return { call, brokerState, lend, access };
}

describe('a Host note over HTTP', () => {
  it('is empty at first, and the owner sees the limit, may edit and gets an empty history', async () => {
    const run = relay();
    await expect(run.call('GET', '/v1/remote/hosts/h1/note', undefined, 'owner')).resolves.toMatchObject({ status: 200, body: { id: 'h1', note: null, canEdit: true, limit: HOST_NOTE_LIMIT, history: [] } });
  });

  it('saves what the owner writes as the person and shows it with its history', async () => {
    const run = relay();
    await expect(run.call('PUT', '/v1/remote/hosts/h1/note', { text: 'Front-end repos under ~/work, use Claude.', why: 'setup' }, 'owner')).resolves.toMatchObject({
      status: 200, body: { note: { text: 'Front-end repos under ~/work, use Claude.', by: { kind: 'person' }, version: 1, why: 'setup' }, history: [{ version: 1 }] } });
  });

  it('refuses text over the limit and credential-shaped text with 400, keeping the note', async () => {
    const run = relay();
    await run.call('PUT', '/v1/remote/hosts/h1/note', { text: 'keep' }, 'owner');
    await expect(run.call('PUT', '/v1/remote/hosts/h1/note', { text: 'x'.repeat(HOST_NOTE_LIMIT + 1) }, 'owner')).rejects.toMatchObject({ status: 400, code: 'invalid_request' });
    await expect(run.call('PUT', '/v1/remote/hosts/h1/note', { text: 'token' + '=' + 'z'.repeat(14) }, 'owner')).rejects.toMatchObject({ status: 400 });
    expect((await run.call('GET', '/v1/remote/hosts/h1/note', undefined, 'owner'))!.body.note.text).toBe('keep');
  });

  it.each([['no text', {}], ['text that is not text', { text: 4 }], ['anything else', { text: 'a', extra: 1 }], ['a reason that is not text', { text: 'a', why: 3 }]])('refuses %s', async (_label, body) => {
    const run = relay();
    await expect(run.call('PUT', '/v1/remote/hosts/h1/note', body, 'owner')).rejects.toMatchObject({ status: 400, code: 'invalid_request' });
  });

  it('restores an earlier version as a new edit', async () => {
    const run = relay();
    await run.call('PUT', '/v1/remote/hosts/h1/note', { text: 'first' }, 'owner');
    await run.call('PUT', '/v1/remote/hosts/h1/note', { text: 'second' }, 'owner');
    const restored = await run.call('POST', '/v1/remote/hosts/h1/note/restore', { version: 1 }, 'owner');
    expect(restored).toMatchObject({ status: 200, body: { note: { text: 'first', version: 3, restoredFrom: 1 }, history: [{ version: 3 }, { version: 2 }, { version: 1 }] } });
    await expect(run.call('POST', '/v1/remote/hosts/h1/note/restore', { version: 99 }, 'owner')).rejects.toMatchObject({ status: 404, code: 'note_version_not_found' });
    await expect(run.call('POST', '/v1/remote/hosts/h1/note/restore', { version: 'one' }, 'owner')).rejects.toMatchObject({ status: 400 });
  });

  describe('for a person the Host is lent to', () => {
    it('reads the note without its history, and may not edit or restore it', async () => {
      const run = relay();
      await run.call('PUT', '/v1/remote/hosts/h1/note', { text: 'Use Claude here.' }, 'owner');
      run.lend();
      const read = await run.call('GET', '/v1/remote/hosts/h1/note', undefined, 'guest');
      expect(read).toMatchObject({ status: 200, body: { note: { text: 'Use Claude here.' }, canEdit: false } });
      expect(read!.body).not.toHaveProperty('history');
      await expect(run.call('PUT', '/v1/remote/hosts/h1/note', { text: 'mine' }, 'guest')).rejects.toMatchObject({ status: 403, code: 'owner_required' });
      await expect(run.call('POST', '/v1/remote/hosts/h1/note/restore', { version: 1 }, 'guest')).rejects.toMatchObject({ status: 403, code: 'owner_required' });
      expect(run.brokerState.hosts.get('h1')!.note!.edits).toHaveLength(1);
    });
    it('is turned away from a Host that is not lent to it', async () => {
      const run = relay();
      await expect(run.call('GET', '/v1/remote/hosts/h1/note', undefined, 'stranger')).rejects.toMatchObject({ status: 403, code: 'host_forbidden' });
    });
  });

  it('answers 404 for an unknown Host and 405 for another method, and leaves other paths alone', async () => {
    const run = relay();
    await expect(run.call('GET', '/v1/remote/hosts/none/note', undefined, 'owner')).rejects.toMatchObject({ status: 404 });
    await expect(run.call('DELETE', '/v1/remote/hosts/h1/note', undefined, 'owner')).resolves.toMatchObject({ status: 405 });
    await expect(run.call('GET', '/v1/remote/hosts/h1/name', undefined, 'owner')).resolves.toBeUndefined();
  });
});

describe('the Host list with a note', () => {
  it('carries the current note to the owner and to a person the Host is lent to, and nothing for a Host without one', () => {
    const run = relay();
    const views = createHostViews({ access: run.access, brokerState: run.brokerState, ownerSubject: 'owner', accountBacked: false, now: () => 0 } as never);
    expect(views.visibleHosts('owner')[0]).not.toHaveProperty('note');
    run.brokerState.hosts.get('h1')!.note = { edits: [{ version: 1, at: 5, by: { kind: 'person' }, text: 'Small memory: at most 2 sessions.' }] };
    expect(views.visibleHosts('owner')[0]).toMatchObject({ note: { text: 'Small memory: at most 2 sessions.', version: 1 } });
    run.lend();
    expect(views.visibleHosts('guest')[0]).toMatchObject({ note: { text: 'Small memory: at most 2 sessions.' } });
  });
});
