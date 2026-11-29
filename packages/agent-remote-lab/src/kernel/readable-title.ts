import { isFramedInput } from '@orchardworks/agent-remote-protocol';

/**
 * A session title the page may show. An agent can title a bot's session after an input the Relay framed (a message from another bot,
 * standing instructions); old data holds such titles, so the page drops them when it shows a title and uses `fallback`.
 */
export const readableTitle = (title: string | undefined, fallback = ''): string => title !== undefined && title !== '' && !isFramedInput(title) ? title : fallback;
