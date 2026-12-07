/**
 * Smart reading of bots' main sessions (`bot-migration.md`, M1 to M3). A bot's main session, the session its view shows and the one that talks
 * with the person, is always read from its journal, whatever the per-Host switch says: a bot's history must stay readable for its successor
 * after a move and for every page that syncs it. Every other session (a sub-session, a triage, a review, a plain session) follows the switch.
 *
 * Contract: `isBotMain` and `readingEnabled` answer from the account's groups as they are now, so a bot that moved is read on its new Host and
 * no longer on its old one. Ports: the account's groups (absent on a Relay without bots) and the switch.
 */
import type { WindowGroup } from '@orchardworks/agent-remote-protocol';
import { accountDirectory } from './assistants.js';
import { journalSessionKey } from './journal-sessions.js';

export interface BotReadingPorts {
  groups?(): readonly WindowGroup[];
  /** Whether the owner turned smart reading on for the provider of the Host. */
  switchOn(hostId: string, providerId: string): boolean;
}

export interface BotReading {
  /** Whether the session is the main session of a bot of the account on that Host. */
  isBotMain(hostId: string, sessionKey: string): boolean;
  /** The bots' main sessions of one Host, as journal session keys with their provider and native id. */
  botSessions(hostId: string): Array<{ sessionKey: string; providerId: string; nativeSessionId: string }>;
  /** Whether the session is read from its journal: the switch is on for its provider, or it is a bot's main session. */
  readingEnabled(hostId: string, providerId: string, sessionKey: string): boolean;
}

export function createBotReading(ports: BotReadingPorts): BotReading {
  const botSessions = (hostId: string) => accountDirectory(ports.groups?.() ?? [])
    .filter(bot => bot.key.startsWith('b_') && bot.hostId === hostId)
    .map(bot => ({ sessionKey: journalSessionKey(bot.providerId, bot.nativeSessionId), providerId: bot.providerId, nativeSessionId: bot.nativeSessionId }));
  const isBotMain = (hostId: string, sessionKey: string) => botSessions(hostId).some(session => session.sessionKey === sessionKey);
  return {
    isBotMain, botSessions,
    readingEnabled: (hostId, providerId, sessionKey) => ports.switchOn(hostId, providerId) || isBotMain(hostId, sessionKey),
  };
}
