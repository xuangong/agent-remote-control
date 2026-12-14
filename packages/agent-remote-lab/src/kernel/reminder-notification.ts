/**
 * How a reminder looks on screen, the one format of every notification Orchard shows (IM R5, item 109): the sender ("Chief needs you",
 * "Builder finished", in the device's language), the start of the message under it, the app's icon and monochrome badge, and the
 * language. The service worker's push reminders (`app-shell/push-worker.ts`) and the page's own reminders (`session-notifications.ts`)
 * both build it here, so no second wording exists. It has no dependency beyond the protocol's types, as a service worker loads it.
 */
import type { PushLocale, PushReminderKind } from '@orchardworks/agent-remote-protocol';

/** The notification's title for each kind, in each language a reminder speaks. */
export const REMINDER_TITLES: Readonly<Record<PushLocale, Readonly<Record<PushReminderKind, string>>>> = {
  en: { needs_you: '{name} needs you', finished: '{name} finished' },
  zh: { needs_you: '{name} 需要你', finished: '{name} 做完了' },
};
/** The title of a staff bot's need, which its chief's notification carries: the chief, then the bot. */
const MEMBER_TITLES: Readonly<Record<PushLocale, string>> = { en: '{name}: {member} needs you', zh: '{name}：{member} 需要你' };
export const REMINDER_ICON = '/app/icon-192.png';
export const REMINDER_BADGE = '/app/icon-monochrome-192.png';
/** The title of a notification that carries no reminder, which Web Push still requires a push to show. */
export const GENERIC_REMINDER_TITLE = 'Orchard';

/** What a reminder says: who sends it (a staff bot's need names its chief and the bot), its kind, the start of its message, the language. */
export interface ReminderContent {
  readonly kind: PushReminderKind;
  readonly name: string;
  readonly member?: string;
  /** The start of the message, the sentence the chat row shows; absent while the device hides previews or there is none. */
  readonly text?: string;
  readonly locale: PushLocale;
}
/** What a reminder shows, apart from what routes it (its tag and click data). */
export interface ReminderAppearance {
  readonly title: string;
  readonly options: { readonly body?: string; readonly lang: string; readonly icon: string; readonly badge: string };
}

export function reminderTitle(content: Pick<ReminderContent, 'kind' | 'name' | 'member' | 'locale'>): string {
  return content.member && content.kind === 'needs_you'
    ? MEMBER_TITLES[content.locale].replace('{name}', content.name).replace('{member}', content.member)
    : REMINDER_TITLES[content.locale][content.kind].replace('{name}', content.name);
}

export function reminderAppearance(content: ReminderContent): ReminderAppearance {
  const text = content.text?.replace(/\s+/g, ' ').trim();
  return { title: reminderTitle(content), options: { ...(text ? { body: text } : {}), lang: content.locale === 'zh' ? 'zh-CN' : 'en', icon: REMINDER_ICON, badge: REMINDER_BADGE } };
}

/** The address of a session outside any assistant in Window mode, as the page reads it (`useWindowWorkspace`). */
export function windowSessionAddress(session: { readonly hostId?: string; readonly providerId: string; readonly nativeSessionId: string }): string {
  return `/?${new URLSearchParams({ host: session.hostId ?? 'local', provider: session.providerId, session: session.nativeSessionId })}`;
}
