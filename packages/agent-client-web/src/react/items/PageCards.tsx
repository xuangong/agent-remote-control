import { useContext, useState } from 'react';
import { LocaleContext, useTranslate } from '../locale.js';
import { MarkdownContent } from '../MarkdownContent.js';
import { PinnedBanner } from '../../primitives/PinnedBanner.js';
import type { PageView } from '../TaskDirectory.js';

/** When a page was written, as a person reads it: the time today, the date and time otherwise. */
export function pageTime(updatedAt: number, locale: string, now = Date.now()): string {
  const at = new Date(updatedAt), today = new Date(now), language = locale === 'zh' ? 'zh-CN' : 'en';
  const time = at.toLocaleTimeString(language, { hour: 'numeric', minute: '2-digit' });
  return at.toDateString() === today.toDateString() ? time : `${at.toLocaleDateString(language, { month: 'short', day: 'numeric' })} ${time}`;
}

/** The page body without a leading heading that only repeats the page's title, which the banner above it already says. */
export function withoutTitleHeading(markdown: string, title: string): string {
  const match = /^\s*#\s+(.+?)\s*#*\s*(?:\r?\n|$)/.exec(markdown);
  return match && match[1]!.trim().toLowerCase() === title.trim().toLowerCase() ? markdown.slice(match[0].length).replace(/^\s*\n/, '') : markdown;
}

/**
 * The team page of a bot as a banner above its conversation and its chief's, in the column's flow, read from the bot's record, so a rewrite
 * changes the banner where it stands and adds no entry. It is closed to its title and who wrote it when; the person opens it to read the table.
 */
export function PageCards({ pages }: { readonly pages: readonly PageView[] }) {
  const t = useTranslate();
  const locale = useContext(LocaleContext);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  if (!pages.length) return null;
  const toggle = (key: string, next: boolean) => setOpen(current => { const result = new Set(current); if (next) result.add(key); else result.delete(key); return result; });
  return <div className="agent-page-cards" data-page-cards="">
    {pages.map(page => {
      const key = `${page.botId}/${page.pageId}`, shown = open.has(key);
      return <div key={key} className="agent-page-card" data-page-card={page.pageId} data-open={shown || undefined} role="group" aria-label={t('timeline.page.label', { title: page.title })}>
        <PinnedBanner title={page.title} summary={t('timeline.page.updated', { name: page.bot, time: pageTime(page.updatedAt, locale) })} expanded={shown} onToggle={next => toggle(key, next)}
          expandLabel={t('timeline.page.open')} collapseLabel={t('timeline.page.close')}>
          <MarkdownContent className="agent-page-content" markdown={withoutTitleHeading(page.contents, page.title)} />
        </PinnedBanner>
      </div>;
    })}
  </div>;
}
