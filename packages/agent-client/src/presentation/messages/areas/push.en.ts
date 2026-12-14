/** Push notifications on this device (Settings > Assistants, I5c). */
export const push = {
  'push.title': 'Notify me on this device',
  'push.hint': 'When an assistant needs you or finishes, even with Orchard closed',
  'push.on': 'On for this device.',
  'push.previews': 'Show previews',
  'push.previews.hint': 'A notification starts the message. Off, it says only who it is from.',
  'push.paused': 'Paused: Notifications is off on this device.',
  'push.install': 'On iPhone and iPad, only Orchard on the Home Screen can notify you. Tap Share, then Add to Home Screen, and open Orchard from there.',
  'push.unsupported': 'This browser cannot notify you while Orchard is closed.',
  'push.server': 'This server does not send notifications.',
  'push.blocked': 'Notifications are blocked for this site. Allow them in the browser’s site settings, then turn this on.',
  'push.offAllowed': 'Notifications are allowed here, but push is off: Orchard reminds you only while it is open.',
  'push.offNotice': 'Push is off on this device: Orchard reminds you only while it is open.',
  'push.failed': 'Notifications could not be turned on. Try again.',
} as const;
