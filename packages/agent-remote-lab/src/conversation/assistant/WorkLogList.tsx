import { useContext } from 'react';
import { LocaleContext, useTranslate, type WorkLogLine } from '@orchardworks/agent-client-web/react';
import { dateLocale, replyTime } from '../../kernel/reply-time.js';
import { DetailRow, DetailsRows } from './details-kit.js';

/** A bot's work log as the person reads it: a dated list, newest first, each entry opening to the answer; read only. */
export function WorkLogList({ entries }: { entries: readonly WorkLogLine[] }) {
  const t = useTranslate();
  const locale = useContext(LocaleContext);
  return <DetailsRows>{entries.map(entry => <DetailRow key={entry.seq} title={t('details.workLogRow', { where: entry.where, question: entry.question })} attrs={{ 'data-work-log': String(entry.seq) }}
    subtitle={replyTime(entry.at, undefined, dateLocale(locale), t)} more={<div className="lab-details-more"><p>{entry.answer}</p></div>} />)}</DetailsRows>;
}
