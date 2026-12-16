import { describe, expect, it } from 'vitest';
import * as protocol from './index.js';

const version = '1.8.0' as const;
const negotiate = { protocolVersion: version, type: 'negotiate' as const };
const frame = (type: string, rest = {}) => ({ protocolVersion: version, type, ...rest });

describe('session channel framing', () => {
  it('round trips a bounded session migration and rejects incomplete target identities', () => {
    const from = { hostId: 'host', providerId: 'codex', nativeSessionId: 'original', agentId: 'original-agent' };
    const migration = { id: 'edit', from, to: { ...from, nativeSessionId: 'branch', agentId: 'branch-agent' }, createdAt: 1 };
    const message = frame('session_migrated', { migration });
    const encoded = protocol.encodeSessionChannelServerMessage(message as never);
    expect(encoded.status).toBe('ok');
    if (encoded.status === 'ok') expect(protocol.decodeSessionChannelServerMessage(encoded.json)).toEqual({ status: 'ok', value: message });
    expect(protocol.decodeSessionChannelServerMessage(JSON.stringify(frame('session_migrated', { migration: { ...migration, to: { nativeSessionId: 'branch' } } }))).status).toBe('rejected');
  });
  it('round trips session state feeds, reads an unknown state as its fallback on a page, and refuses it where records are checked strictly', () => {
    const update = frame('session_states', { snapshot: true, hosts: [{ hostId: 'host', online: true, confirmedAgeMs: 5 }, { hostId: 'back', online: false, reconnectingMs: 28_000 }],
      states: [{ hostId: 'host', providerId: 'codex', nativeSessionId: 'thread', state: 'waiting', updatedAt: 10, ageMs: 2 }],
      removed: [{ hostId: 'host', providerId: 'claude', nativeSessionId: 'gone' }] });
    const encoded = protocol.encodeSessionChannelServerMessage(update as never);
    expect(encoded.status).toBe('ok');
    if (encoded.status === 'ok') expect(protocol.decodeSessionChannelServerMessage(encoded.json)).toEqual({ status: 'ok', value: update });
    const unknown = JSON.stringify(frame('session_states', { states: [{ hostId: 'host', providerId: 'codex', nativeSessionId: 'thread', state: 'unknown', ageMs: 0 }] }));
    expect(protocol.decodeSessionChannelServerMessage(unknown)).toMatchObject({ status: 'ok', value: { states: [{ state: 'idle' }] } });
    expect(protocol.decodeSessionChannelServerMessageStrictly(unknown).status).toBe('rejected');
  });
  it('round trips all client and server frame kinds', () => {
    expect(protocol.encodeSessionChannelClientMessage).toBeTypeOf('function');
    for (const value of [frame('subscribe', { subscriptionId: 1, agentId: 'a', message: negotiate }), frame('message', { subscriptionId: 1, message: negotiate }), frame('unsubscribe', { subscriptionId: 1 }), frame('ping')]) {
      const encoded = protocol.encodeSessionChannelClientMessage(value as never);
      expect(encoded.status).toBe('ok');
      if (encoded.status === 'ok') expect(protocol.decodeSessionChannelClientMessage(encoded.json)).toEqual({ status: 'ok', value });
    }
    for (const value of [frame('ready'), frame('pong'), frame('closed', { subscriptionId: 1, code: 1008, reason: 'Denied' }), frame('message', { subscriptionId: 1, message: { protocolVersion: version, type: 'negotiated' } }), frame('message', { subscriptionId: 1, message: { protocolVersion: '2.0.0', type: 'protocol_error', payload: { code: 'incompatible_protocol_version', message: 'Upgrade', recoverable: false } } })]) {
      const encoded = protocol.encodeSessionChannelServerMessage(value as never);
      expect(encoded.status).toBe('ok');
      if (encoded.status === 'ok') expect(protocol.decodeSessionChannelServerMessage(encoded.json)).toEqual({ status: 'ok', value });
    }
  });

  it('rejects unsafe IDs, extra fields, wrong versions and invalid nested messages', () => {
    expect(protocol.decodeSessionChannelClientMessage).toBeTypeOf('function');
    for (const subscriptionId of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      expect(protocol.decodeSessionChannelClientMessage(JSON.stringify(frame('unsubscribe', { subscriptionId }))).status).toBe('rejected');
    }
    for (const value of [frame('ping', { extra: true }), { ...frame('ping'), protocolVersion: '2.0.0' }, frame('subscribe', { subscriptionId: 1, agentId: '', message: negotiate }), frame('subscribe', { subscriptionId: 1, agentId: 'a', message: { ...negotiate, type: 'cancel' } }), frame('message', { subscriptionId: 1, message: { ...negotiate, protocolVersion: '2.0.0' } })]) {
      expect(protocol.decodeSessionChannelClientMessage(JSON.stringify(value)).status).toBe('rejected');
    }
    expect(protocol.decodeSessionChannelClientMessage('{').status).toBe('rejected');
  });
});

it('round trips native title updates and bounds their identity and revision', () => {
  const session = { hostId: 'host', providerId: 'codex', nativeSessionId: 'native', title: 'Renamed', revision: 12 };
  const message = frame('session_title_updated', { session });
  const encoded = protocol.encodeSessionChannelServerMessage(message as never);
  expect(encoded.status).toBe('ok');
  if (encoded.status === 'ok') expect(protocol.decodeSessionChannelServerMessage(encoded.json)).toEqual({ status: 'ok', value: message });
  for (const invalid of [{ ...session, hostId: '' }, { ...session, title: 'x'.repeat(513) }, { ...session, revision: -1 }, { ...session, revision: Number.MAX_SAFE_INTEGER + 1 }]) {
    expect(protocol.decodeSessionChannelServerMessage(JSON.stringify(frame('session_title_updated', { session: invalid }))).status).toBe('rejected');
  }
  // A field a newer Relay added is read past and dropped (protocol.md, "Additive fields").
  expect(protocol.decodeSessionChannelServerMessage(JSON.stringify(frame('session_title_updated', { session: { ...session, extra: true } })))).toEqual({ status: 'ok', value: message });
});

it('round trips the groups feed, a snapshot and a change with deletions, and refuses a group without its revision', () => {
  for (const message of [frame('window_groups', { snapshot: true, groups: [{ id: 'release', revision: 3 }] }), frame('window_groups', { groups: [{ id: 'release', revision: 4 }], removed: ['archive'] })]) {
    const encoded = protocol.encodeSessionChannelServerMessage(message as never);
    expect(encoded.status).toBe('ok');
    if (encoded.status === 'ok') expect(protocol.decodeSessionChannelServerMessage(encoded.json)).toEqual({ status: 'ok', value: message });
  }
  for (const groups of [[{ id: 'release' }], [{ id: '', revision: 1 }], [{ id: 'release', revision: -1 }]]) {
    expect(protocol.decodeSessionChannelServerMessage(JSON.stringify(frame('window_groups', { groups }))).status).toBe('rejected');
  }
  // A field a newer Relay added is read past and dropped, whatever it holds.
  expect(protocol.decodeSessionChannelServerMessage(JSON.stringify(frame('window_groups', { groups: [{ id: 'release', revision: 1, title: 'Release' }] }))))
    .toEqual({ status: 'ok', value: frame('window_groups', { groups: [{ id: 'release', revision: 1 }] }) });
});

it('round trips the change signals and their offer in the ready frame, reads a list it does not know as other, and refuses a signal of nothing (item 128)', () => {
  for (const message of [frame('lists_changed', { lists: [{ list: 'hosts', version: 2 }, { list: 'teams', version: 7 }] }), frame('ready', { lists: 1 }), frame('ready', { successions: 1, preemption: 1, lists: 1 })]) {
    const encoded = protocol.encodeSessionChannelServerMessage(message as never);
    expect(encoded.status).toBe('ok');
    if (encoded.status === 'ok') expect(protocol.decodeSessionChannelServerMessage(encoded.json)).toEqual({ status: 'ok', value: message });
  }
  for (const lists of [[], [{ list: 'hosts', version: 0 }], [{ list: 'hosts' }]]) {
    expect(protocol.decodeSessionChannelServerMessage(JSON.stringify(frame('lists_changed', { lists }))).status).toBe('rejected');
  }
  // A list a newer Relay signals that this page does not read is read as `other`, which the page ignores.
  expect(protocol.decodeSessionChannelServerMessage(JSON.stringify(frame('lists_changed', { lists: [{ list: 'files', version: 1 }] }))))
    .toEqual({ status: 'ok', value: frame('lists_changed', { lists: [{ list: 'other', version: 1 }] }) });
  expect(protocol.decodeSessionChannelServerMessage(JSON.stringify(frame('ready', { lists: 2 }))).status).toBe('rejected');
  expect(protocol.CHANGE_SIGNAL_LISTS).toEqual(['hosts', 'teams', 'chains', 'relations']);
});
