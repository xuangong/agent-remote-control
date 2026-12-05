import { describe, expect, it } from 'vitest';
import { conversationSync } from './conversation-sync.js';
import type { AgentReplicaState } from '../replica/types.js';

function replica(timeline: Partial<AgentReplicaState['timeline']> = {}): AgentReplicaState {
  return {
    agent: { id: 'a' } as AgentReplicaState['agent'],
    timeline: { epoch: 'e1', initialized: true, entries: [], nextSeq: 4, hasOlder: false, pendingLive: [], ...timeline },
    pendingInteractions: [], interactionRevision: 0, interactionChanges: {}, resources: {}, diagnostics: [], retiredEpochs: [],
  };
}

describe('conversationSync', () => {
  it('has nothing to say before a replica holds rows', () => {
    expect(conversationSync(undefined, { online: true })).toBeUndefined();
    expect(conversationSync({ ...replica(), agent: null }, { online: true })).toBeUndefined();
    expect(conversationSync(replica({ initialized: false, restoredFromDevice: true }), { online: true })).toBeUndefined();
  });

  it('is syncing while the rows are the device copy, and ends when the first page confirms them', () => {
    expect(conversationSync(replica({ restoredFromDevice: true }), { online: true })).toBe('syncing');
    expect(conversationSync(replica(), { online: true })).toBeUndefined();
  });

  it('is syncing while a replacement epoch is heard of and not yet read', () => {
    expect(conversationSync(replica({ pendingEpoch: 'e2' }), { online: true })).toBe('syncing');
  });

  it('says it shows saved history, instead of syncing forever, while the device is offline', () => {
    expect(conversationSync(replica({ restoredFromDevice: true }), { online: false })).toBe('offline_saved');
    expect(conversationSync(replica({ restoredFromDevice: true }), { online: true })).toBe('syncing');
  });

  it('does not call a caught-up conversation offline', () => {
    expect(conversationSync(replica(), { online: false })).toBeUndefined();
  });

  it('names the computer being away instead of syncing while the device copy waits for a page the Relay cannot serve', () => {
    expect(conversationSync(replica({ restoredFromDevice: true }), { online: true, hostOnline: false })).toBe('host_offline');
    expect(conversationSync(replica({ restoredFromDevice: true }), { online: true, hostOnline: true })).toBe('syncing');
    expect(conversationSync(replica({ restoredFromDevice: true }), { online: false, hostOnline: false })).toBe('offline_saved');
  });

  it('says the Controller is preparing once the page is read and the runtime starts, apart from syncing', () => {
    const preparing = { ...replica(), sessionControl: { access: 'control' as const, available: true, preparing: true as const } };
    expect(conversationSync(preparing, { online: true })).toBe('preparing');
    expect(conversationSync({ ...preparing, timeline: { ...preparing.timeline, restoredFromDevice: true } }, { online: true })).toBe('syncing');
    expect(conversationSync({ ...preparing, sessionControl: { access: 'control', available: true } }, { online: true })).toBeUndefined();
  });

  it('says nothing of preparing while the device is offline: the saved copy is all there is', () => {
    const preparing = { ...replica(), sessionControl: { access: 'control' as const, available: true, preparing: true as const } };
    expect(conversationSync(preparing, { online: false })).toBeUndefined();
  });
});
