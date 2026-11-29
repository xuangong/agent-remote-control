import { isFramedInput } from '@orchardworks/agent-remote-protocol';

/**
 * A native agent titles a session after its first prompt when nobody named it. For a bot's session that prompt is often an input the
 * Relay framed (a message from another bot, standing instructions, a sub-session's result), which says nothing about the conversation:
 * such a title is replaced by `fallback`, or by nothing when there is none.
 */
export function readableTitle(title: string): string | undefined;
export function readableTitle(title: string, fallback: string): string;
export function readableTitle(title: string | undefined): string | undefined;
export function readableTitle(title: string | undefined, fallback?: string): string | undefined {
  return title !== undefined && isFramedInput(title) ? fallback : title;
}
