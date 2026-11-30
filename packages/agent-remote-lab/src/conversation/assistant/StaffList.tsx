import { AssistantAvatar } from '@orchardworks/agent-client-web/primitives';
import { useTaskDirectory, useTranslate } from '@orchardworks/agent-client-web/react';
import { DetailRow, DetailsRows } from './details-kit.js';

/** The standing bots a bot manages: one row each with its avatar and name; a row opens that bot's chat where the page can open it. */
export function StaffList({ bots }: { bots: readonly { botId: string; name: string }[] }) {
  const t = useTranslate();
  const directory = useTaskDirectory();
  return <DetailsRows label={t('details.bots')}>{bots.map(bot => <DetailRow key={bot.botId} title={bot.name} leading={<AssistantAvatar id={bot.botId} size={28} />}
    {...(directory?.canOpenBot?.(bot.botId) ? { onOpen: () => directory.openBot?.(bot.botId) } : {})} />)}</DetailsRows>;
}
