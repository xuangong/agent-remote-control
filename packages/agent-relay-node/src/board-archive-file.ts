/**
 * The bots' board archives of a Node Relay (bot-board.md K6): a signed file of their own beside the state file, which a Relay without
 * archives never opens, so it neither reads nor deletes them when it rewrites the state.
 */
import { hostedAuthStorageIdentity, type HostedAuthOptions, type HostedRelayState, type StoredBoardArchives } from '@orchardworks/agent-relay-core';
import { openGatewayState } from './gateway-state.js';

export type BoardArchiveFile = ReturnType<typeof openGatewayState<StoredBoardArchives>>;
/** The file of the bots' board archives, beside the state file. */
export const boardArchiveFile = (stateFile: string) => stateFile + '.board-archives.json';
export function openBoardArchiveFile(stateFile: string, auth: HostedAuthOptions): BoardArchiveFile {
  return openGatewayState<StoredBoardArchives>(boardArchiveFile(stateFile), auth.secret, `board-archives\0${hostedAuthStorageIdentity(auth)}`);
}
/** What each archive file holds now, so a commit that leaves the archives as they are does not write them. */
const written = new WeakMap<BoardArchiveFile, string>();
/**
 * Writes the archives, when they changed, and then the state. A crash between the two leaves archived copies of items the stored state
 * still holds on their boards, which the load does not repeat, and loses nothing.
 */
export async function commitWithArchives(state: { commit(value: HostedRelayState): Promise<void> }, archives: BoardArchiveFile, value: HostedRelayState, next: StoredBoardArchives | undefined): Promise<void> {
  const text = next && JSON.stringify(next);
  if (text !== undefined && text !== (written.get(archives) ?? JSON.stringify(archives.initial ?? { version: 1, accounts: [] }))) {
    await archives.commit(next!);
    written.set(archives, text);
  }
  await state.commit(value);
}
