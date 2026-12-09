import { describe, expect, it } from 'vitest';
import { NORMAL_HOLD_MS, type TeamMessage } from '@orchardworks/agent-remote-protocol';
import { compactTeamDeliveries, withoutHeldInput, type SavedTeam } from './team-delivery.js';

// What a Host is given of a bot's inbox: acks and normal messages wait for the receiver's next turn; a normal one goes by itself after 30 minutes.
let serial = 0;
const message = (over: Partial<TeamMessage> = {}): TeamMessage => ({ id: `x${++serial}`, from: 'seat', to: 'seat', text: 'Hi.', status: 'queued', createdAt: 0, ...over });
const team = (messages: TeamMessage[]) => ({ id: 't', messages }) as unknown as SavedTeam;
const given = (messages: TeamMessage[], now: number) => withoutHeldInput(team(messages), now).messages.map(item => item.id);

describe('input kept back for the receiver\'s next turn', () => {
  it('keeps back a normal message and an ack while nothing else waits for the seat', () => {
    const normal = message({ priority: 'normal' }), ack = message({ ack: true });
    expect(given([normal, ack], 1000)).toEqual([]);
  });
  it('gives them with any other input for the same seat: an urgent message, a result, a routine run', () => {
    const normal = message({ priority: 'normal' }), ack = message({ ack: true }), urgent = message({ priority: 'urgent' });
    expect(given([normal, ack, urgent], 1000)).toEqual([normal.id, ack.id, urgent.id]);
    const result = message({ text: '[Sub-session s · result]' });
    expect(given([normal, result], 1000)).toEqual([normal.id, result.id]);
    // Input for another seat wakes nothing here.
    expect(given([normal, message({ to: 'other' })], 1000)).toHaveLength(1);
  });
  it('gives a normal message by itself once it has waited 30 minutes, and the acks that wait with it', () => {
    const normal = message({ priority: 'normal', createdAt: 0 }), ack = message({ ack: true });
    expect(given([normal, ack], NORMAL_HOLD_MS - 1)).toEqual([]);
    expect(given([normal, ack], NORMAL_HOLD_MS)).toEqual([normal.id, ack.id]);
  });
  it('keeps no priority in the receipt of a delivered message, so the Team stays valid (E38 got 409 on 2026-12-09)', () => {
    const saved = { id: 't', status: 'active', source: { controllerId: 'mac', providerId: 'claude', nativeSessionId: 'main' }, revision: 1, createdAt: 0, updatedAt: 0, members: [], messages: [] } as unknown as SavedTeam;
    const delivered = message({ priority: 'urgent', status: 'accepted', acceptance: 'started' });
    saved.messages = [delivered];
    compactTeamDeliveries(saved, 1000);
    expect(saved.messages).toEqual([]);
    expect(saved.deliveryReceipts).toEqual([expect.not.objectContaining({ priority: expect.anything() })]);
    expect(Object.keys(saved.deliveryReceipts![0]!)).not.toContain('priority');
  });
  it('keeps no steer in the receipt of a delivered message, which the receipt schema refuses (E37 got "A Team record is invalid" on 2026-12-10)', () => {
    const saved = { id: 't', status: 'active', source: { controllerId: 'mac', providerId: 'claude', nativeSessionId: 'main' }, revision: 1, createdAt: 0, updatedAt: 0, members: [], messages: [] } as unknown as SavedTeam;
    saved.messages = [message({ priority: 'urgent', steer: true, status: 'accepted', acceptance: 'handled' })];
    compactTeamDeliveries(saved, 1000);
    expect(Object.keys(saved.deliveryReceipts![0]!)).not.toContain('steer');
  });
  it('never keeps back what is already on its way', () => {
    const sent = message({ priority: 'normal', status: 'dispatching' });
    expect(given([sent], 1)).toEqual([sent.id]);
  });
});
