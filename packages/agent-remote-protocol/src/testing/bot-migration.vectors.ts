import { MOVE_COOLDOWN_MS, type MoveFacts, type MoveRefusal } from '../bot-migration.js';

/**
 * When a bot may move, as named rows: facts in, refusal out (undefined: the move may start). The Relay's route and the page's move dialog both read
 * this table, the Relay through the facts it holds, the page through what it shows; every refusal has a row, and the order between neighbours has one.
 */
export interface MoveRefusalVector { readonly name: string; readonly facts: MoveFacts; readonly refusal: MoveRefusal | undefined }

const NOW = 10 * MOVE_COOLDOWN_MS;
const ready: MoveFacts = { now: NOW, active: false, same: false, target: { online: true, overloaded: false, providerPresent: true }, activity: 'idle', sourceJournal: true };

export const MOVE_REFUSAL_VECTORS: readonly MoveRefusalVector[] = [
  { name: 'an idle bot with a journal moves to an online computer with room and the agent', facts: ready, refusal: undefined },
  { name: 'a bot that moved more than an hour ago may move again', facts: { ...ready, lastMoveAt: NOW - MOVE_COOLDOWN_MS }, refusal: undefined },
  { name: 'a move under way refuses another, before anything else', facts: { ...ready, active: true, lastMoveAt: NOW, same: true }, refusal: 'move_in_progress' },
  { name: 'a bot that moved within the hour waits', facts: { ...ready, lastMoveAt: NOW - MOVE_COOLDOWN_MS + 1 }, refusal: 'move_cooldown' },
  { name: 'the cooldown comes before a target that is where the bot is', facts: { ...ready, lastMoveAt: NOW - 1, same: true }, refusal: 'move_cooldown' },
  { name: 'moving to where the bot already is, with the same agent, is refused', facts: { ...ready, same: true }, refusal: 'target_same' },
  { name: 'a computer the account does not have is refused', facts: { ...ready, target: undefined }, refusal: 'target_unknown' },
  { name: 'an offline computer is refused, before its agents are read', facts: { ...ready, target: { online: false, overloaded: true, providerPresent: false } }, refusal: 'target_offline' },
  { name: 'a computer without the chosen agent is refused', facts: { ...ready, target: { online: true, overloaded: false, providerPresent: false } }, refusal: 'target_provider_missing' },
  { name: 'an overloaded computer is refused', facts: { ...ready, target: { online: true, overloaded: true, providerPresent: true } }, refusal: 'target_overloaded' },
  { name: 'a target folder that failed its readiness check is refused', facts: { ...ready, targetReady: false }, refusal: 'target_not_ready' },
  { name: 'an overloaded computer is told before its folder', facts: { ...ready, target: { online: true, overloaded: true, providerPresent: true }, targetReady: false }, refusal: 'target_overloaded' },
  { name: 'a folder that is not ready is told before the bot\'s own state', facts: { ...ready, targetReady: false, activity: 'working' }, refusal: 'target_not_ready' },
  { name: 'a target problem is told before the bot\'s own state', facts: { ...ready, target: { online: false, overloaded: false, providerPresent: true }, activity: 'working' }, refusal: 'target_offline' },
  { name: 'a bot in the middle of a turn waits for it to end', facts: { ...ready, activity: 'working' }, refusal: 'bot_working' },
  { name: 'a bot waiting for the person is refused', facts: { ...ready, activity: 'needs_you' }, refusal: 'bot_needs_you' },
  { name: 'a bot without a journal head is refused: its successor could not read it', facts: { ...ready, sourceJournal: false }, refusal: 'source_no_journal' },
  { name: 'a busy bot is told before a missing journal', facts: { ...ready, activity: 'working', sourceJournal: false }, refusal: 'bot_working' },
];
