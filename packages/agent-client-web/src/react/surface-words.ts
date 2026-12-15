// The words of a lazily loaded surface's waiting and failure states (lazy-surface.tsx). Inside a `LocaleProvider` they come from the
// message catalogue (common.loading, common.partUnavailable, common.retry, common.close); outside it, where the sign-in entry keeps the
// catalogue out of its chunk, from the small table below in the device's language. A test keeps the table equal to the catalogue.
import { createContext, useContext } from 'react';
import { effectiveLocale, LANGUAGE_STORAGE_KEY, readLanguageChoice, type Locale } from '@orchardworks/agent-client/locale';

export interface SurfaceWords { readonly loading: string; readonly unavailable: string; readonly retry: string; readonly close: string }

export const SURFACE_WORDS: Readonly<Record<Locale, SurfaceWords>> = {
  en: { loading: 'Loading…', unavailable: 'This part did not load. The rest of the app still works.', retry: 'Retry', close: 'Close' },
  zh: { loading: '正在加载…', unavailable: '这部分没有加载出来，应用的其他部分仍可使用。', retry: '重试', close: '关闭' },
};

export const SurfaceWordsContext = createContext<SurfaceWords | undefined>(undefined);

function deviceLocale(): Locale {
  try {
    const languages = typeof navigator === 'undefined' ? [] : navigator.languages?.length ? navigator.languages : [navigator.language ?? 'en'];
    return effectiveLocale(readLanguageChoice(globalThis.localStorage?.getItem(LANGUAGE_STORAGE_KEY)), languages);
  } catch { return 'en'; }
}

export function useSurfaceWords(): SurfaceWords {
  return useContext(SurfaceWordsContext) ?? SURFACE_WORDS[deviceLocale()];
}
