import { useContext } from 'react';
import { LocaleContext, useTranslate, type AnswerSession } from '@orchardworks/agent-client-web/react';
import { dateLocale, replyTime } from '../../kernel/reply-time.js';
import { DetailRow, DetailsRows } from './details-kit.js';

/** The sessions a bot has open to answer the person's mentions, one per conversation it was asked from; read only. */
export function AnsweringList({ sessions }: { sessions: readonly AnswerSession[] }) {
  const t = useTranslate();
  const locale = useContext(LocaleContext);
  return <DetailsRows>{sessions.map(session => <DetailRow key={session.teamId} title={session.conversation} attrs={{ 'data-answering': session.teamId }}
    subtitle={t('details.answeringMeta', { count: session.count, time: replyTime(session.lastAt, undefined, dateLocale(locale), t) })} />)}</DetailsRows>;
}
