// A bot's avatar, as the roster, a dock, a tile and a conversation all draw it.
import type { WindowBotDetails } from '@orchardworks/agent-remote-protocol';
import { AssistantAvatar, PresenceDot, type PresenceDotState } from '@orchardworks/agent-client-web/primitives';
import type { AvatarMood } from '@orchardworks/agent-client-web/theme';

/** A bot's presence as its avatar shows it: the state and its words (tooltip and accessible name); `halo` while work goes on for an online bot. */
export interface BotPicturePresence { state: PresenceDotState; label: string; halo?: true }

/** A bot's avatar: generated from its view id, which survives a handoff, unless its stored picture overrides it. With `presence` it carries the presence dot on its corner. */
export function BotPicture({ id, picture, size = 26, mood = 'idle', presence }: Pick<WindowBotDetails, 'picture'> & { id: string; size?: number; mood?: AvatarMood; presence?: BotPicturePresence }) {
  const avatar = <AssistantAvatar id={id} {...(picture ? { picture } : {})} size={size} mood={mood} />;
  if (!presence) return avatar;
  return <span className="orchard-presence-host" data-presence-host="">{avatar}<PresenceDot state={presence.state} label={presence.label} size={size >= 36 ? 12 : 10} halo={presence.halo === true} /></span>;
}
