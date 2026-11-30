import { useContext } from 'react';
import { LocaleContext, MarkdownContent, useTranslate, type PageView } from '@orchardworks/agent-client-web/react';
import { dateLocale, replyTime } from '../../kernel/reply-time.js';
import { DetailRow, DetailsRows } from './details-kit.js';

/** The pages a standing bot keeps, newest write first: a row shows its title and when it was written, and opens to the page. Read only: only the bot edits a page. */
export function PagesList({ pages }: { pages: readonly PageView[] }) {
  const t = useTranslate();
  const locale = useContext(LocaleContext);
  return <div className="lab-details-list">
    <ul className="lab-details-rows" data-pages="">{pages.map(page => <DetailRow key={page.pageId} title={page.title} moreLabel={t('timeline.page.label', { title: page.title })}
      subtitle={[t('details.pageUpdated', { time: replyTime(page.updatedAt, undefined, dateLocale(locale), t) }), page.team ? t('details.pageTeam') : undefined].filter(Boolean).join(' · ')}
      more={<div className="lab-details-more"><MarkdownContent markdown={page.contents} /></div>} />)}</ul>
  </div>;
}
