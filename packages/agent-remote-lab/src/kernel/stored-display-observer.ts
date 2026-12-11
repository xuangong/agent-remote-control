import type { AgentReplica } from '@orchardworks/agent-client';
import type { ControllerLocation } from '@orchardworks/agent-remote-protocol/model';
import { recoveryGeneration } from './conversation-recovery.js';
import { pinStoredSession, saveStoredDisplay } from './stored-display.js';

/**
 * A shared session keeps what this device stores of it when a page of the connection was confirmed (its first one, a reconnect's), when a
 * turn ends, and when the connection closes: the replica may leave memory with it, and the copy must then hold every row it confirmed, including the live
 * rows of a turn still running. Between those moments nothing is written.
 */
export function observeStoredDisplay(baseUrl: string, target: ControllerLocation, replica: AgentReplica): () => void {
  const generation = recoveryGeneration(baseUrl);
  const unpin = pinStoredSession(baseUrl, target);
  const save = () => { if (recoveryGeneration(baseUrl) === generation) saveStoredDisplay(baseUrl, target, replica.getState()); };
  // An older page says nothing about the newest window; a forward page and a tail do.
  // Content this connection already confirmed before it knew which session it was is kept now.
  save();
  const stopPages = replica.subscribeHistory((_epoch, direction) => { if (direction !== 'before') save(); });
  let working = !!replica.getState().agent?.activeTurn;
  const stopTurns = replica.subscribe(() => {
    const now = !!replica.getState().agent?.activeTurn;
    if (working && !now) save();
    working = now;
  });
  return () => { stopPages(); stopTurns(); save(); unpin(); };
}
