import { botPresence, presenceTitle, presenceWords, type BotPresence, type BotPresenceFacts, type Translate } from '@orchardworks/agent-client';
import type { BotPicturePresence } from './BotPicture.js';

/** A bot's presence as every surface shows it: the state, its one word, its reason and its full text (tooltip and accessible name). */
export interface PresenceView {
  presence: BotPresence; label: string; detail?: string; title: string; picture: BotPicturePresence;
  /** What works for an online bot ("2 sub-sessions working", "Running in the background"), which the header and the card say after the word. */
  delegated?: string;
}

/**
 * The one place a surface turns a bot's facts into presence and words: the roster row, the conversation's second line and the details card all call it, so they say the same
 * thing. `needsYou` is a need the row knows beyond its own turn (a bot it leads, a side task, a chain). Nothing is shown until the Host's Controller has said enough.
 */
export function presenceView(facts: BotPresenceFacts, t: Translate, needsYou = false): PresenceView | undefined {
  const presence = botPresence({ ...facts, ...(needsYou ? { needsYou: true } : {}) });
  if (!presence) return undefined;
  const names = { ...(facts.host?.name ? { host: facts.host.name } : {}), ...(facts.provider?.name ? { provider: facts.provider.name } : {}) };
  const { label, detail } = presenceWords(presence, t, names), title = presenceTitle(presence, t, names);
  return { presence, label, ...(detail ? { detail } : {}), ...((presence.delegated || presence.background) && detail ? { delegated: detail } : {}), title, picture: { state: presence.state, label: title, ...(presence.delegated || presence.background ? { halo: true as const } : {}) } };
}
