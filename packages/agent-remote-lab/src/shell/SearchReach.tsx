import { LocaleContext, useTranslate } from '@orchardworks/agent-client-web/react';
import { useContext } from 'react';

/** The day a search reaches back to, as month and day in the page's language, with the year when it is not this year's. */
export const reachDay = (reach: number, locale: string, now: number = Date.now()): string => {
  const date = new Date(reach);
  return date.toLocaleDateString(locale === 'zh' ? 'zh-CN' : 'en-GB', { month: 'short', day: 'numeric', year: date.getFullYear() === new Date(now).getFullYear() ? undefined : 'numeric' });
};

/** What the palette says while the search has not reached every chat's start: how far back it looked, after "No results" when nothing matched. */
export default function SearchReach({ reach, empty }: { reach: number; empty: boolean }) {
  const t = useTranslate();
  const locale = useContext(LocaleContext);
  return <>{empty ? `${t('navigation.palette.noResults')}. ` : ''}{t('navigation.palette.searchedBackTo', { date: reachDay(reach, locale) })}</>;
}
