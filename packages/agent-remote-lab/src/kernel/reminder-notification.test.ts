// @vitest-environment node
import { expect, it } from 'vitest';
import { REMINDER_BADGE, REMINDER_ICON, reminderAppearance, windowSessionAddress } from './reminder-notification.js';

it.each([
  [{ kind: 'needs_you', name: 'Chief', locale: 'en' }, 'Chief needs you', 'en'],
  [{ kind: 'finished', name: 'Builder', locale: 'zh' }, 'Builder 做完了', 'zh-CN'],
  [{ kind: 'needs_you', name: '主管', member: '评审', locale: 'zh' }, '主管：评审 需要你', 'zh-CN'],
  [{ kind: 'finished', name: 'Chief', member: 'Reviewer', locale: 'en' }, 'Chief finished', 'en'],
] as const)('%j reads "%s" with the app icon, badge and language', (content, title, lang) => {
  expect(reminderAppearance(content)).toEqual({ title, options: { lang, icon: REMINDER_ICON, badge: REMINDER_BADGE } });
});

it('starts the message under the sender on one line, and says nothing more without one', () => {
  expect(reminderAppearance({ kind: 'finished', name: 'Chief', locale: 'en', text: '  Deployed.\n\nAll checks pass. ' }).options.body).toBe('Deployed. All checks pass.');
  expect(reminderAppearance({ kind: 'finished', name: 'Chief', locale: 'en', text: ' \n ' }).options).not.toHaveProperty('body');
});

it('opens a session outside any assistant at its Window mode address', () => {
  expect(windowSessionAddress({ hostId: 'mac', providerId: 'codex', nativeSessionId: 'a b' })).toBe('/?host=mac&provider=codex&session=a+b');
  expect(windowSessionAddress({ providerId: 'codex', nativeSessionId: 'n' })).toBe('/?host=local&provider=codex&session=n');
});
