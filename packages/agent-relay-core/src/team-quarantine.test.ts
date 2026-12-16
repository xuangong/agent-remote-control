import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { hostedAuthNamespace } from './hosted-auth.js';
import { decodeHostedSnapshot, encodeHostedSnapshot, encodeValidatedHostedSnapshot, HOSTED_SNAPSHOT_FORMAT } from './record-codec.js';
import { createRelayState, emptyRelayState, type HostedRelayState } from './state.js';
import { clearTeamQuarantine, quarantinedTeamIds } from './team-quarantine.js';

const auth = { origin: 'https://relay.example', issuer: 'https://gateway.example', secret: 'team-quarantine-test-secret-0123456789' };
const NOW = 1_000, bot = 'b_' + '1'.repeat(32);
const inbox = (id: string, botId: string) => ({ id, operationId: `op-${id}`, revision: 1, title: 'Inbox', status: 'active', source: { hostId: 'h', providerId: 'codex', nativeSessionId: 's', title: 'Inbox' },
  members: [{ id: 'm', role: 'requester', hostId: 'h', providerId: 'codex', name: 'Inbox', responsibility: 'Main session.', creation: 'reserved', activity: 'unknown', summary: '', updatedAt: NOW }],
  messages: [], inbox: { botId }, createdAt: NOW, updatedAt: NOW });
function stored(teams: unknown[]): HostedRelayState {
  return { ...emptyRelayState(auth), tenants: [{ subject: 'me', namespace: hostedAuthNamespace(auth, 'me'), broker: { keys: [], hosts: [], bindings: [], creations: [], teams: teams as never } }] };
}
const decode = (state: HostedRelayState) => {
  const records = [...encodeValidatedHostedSnapshot(state, HOSTED_SNAPSHOT_FORMAT).records.values()];
  return decodeHostedSnapshot(records.map(record => record.manifest), records.flatMap(record => record.chunks), auth);
};
let logged: ReturnType<typeof vi.spyOn>;
beforeEach(() => { clearTeamQuarantine(); logged = vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => { logged.mockRestore(); clearTeamQuarantine(); });

it('loads a stored state that holds a Team this Relay finds invalid: the Team stays as stored, logged once, and the account commits', async () => {
  const invalid = inbox('kept', 'not-a-bot-id');
  const loaded = decode(stored([inbox('other', bot), invalid]));
  expect(loaded.tenants[0]!.broker.teams).toEqual([inbox('other', bot), invalid]);
  expect(quarantinedTeamIds()).toEqual(['kept']);
  expect(logged.mock.calls.map(call => JSON.parse(String(call[0])))).toEqual([{ event: 'relay_team_quarantined', teamId: 'kept', problem: expect.stringContaining('/inbox/botId') }]);
  // A restart over the same records keeps it again without a second line, and the state commits other changes with it unchanged.
  const commits: HostedRelayState[] = [];
  const state = createRelayState(auth, { initial: decode(stored([inbox('other', bot), invalid])), commit: async next => { commits.push(next); } }, () => {}, () => {});
  await state.mutate(draft => { draft.tenants[0]!.broker.teams![0]!.title = 'Renamed'; });
  expect(commits.at(-1)!.tenants[0]!.broker.teams!.map(team => [team.id, team.title])).toEqual([['other', 'Renamed'], ['kept', 'Inbox']]);
  expect(logged).toHaveBeenCalledTimes(1);
  // What it stores reads back the same, the kept Team included.
  const records = [...encodeHostedSnapshot(commits.at(-1)!, auth).records.values()];
  expect(decodeHostedSnapshot(records.map(record => record.manifest), records.flatMap(record => record.chunks), auth).tenants[0]!.broker.teams).toEqual(commits.at(-1)!.tenants[0]!.broker.teams);
});

it('still refuses a stored state whose Team record has no id, and a Team changed into another invalid one after load', () => {
  expect(() => decode(stored([{ title: 'no id' }]))).toThrow();
  decode(stored([inbox('kept', 'not-a-bot-id')]));
  expect(() => encodeHostedSnapshot(stored([{ ...inbox('kept', 'not-a-bot-id'), title: 'Changed' }]), auth)).toThrow('Invalid or unsupported Relay state.');
  expect(() => encodeHostedSnapshot(stored([inbox('new', 'also-not-a-bot-id')]), auth)).toThrow('Invalid or unsupported Relay state.');
});
