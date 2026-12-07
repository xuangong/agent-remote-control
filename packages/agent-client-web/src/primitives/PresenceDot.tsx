import { type CSSProperties } from 'react';
import { rootClass } from './classes.js';
import { useMotionState } from './MotionProvider.js';

/** The five states a bot's presence shows (the shared rule in agent-remote-protocol decides which). */
export type PresenceDotState = 'needs_you' | 'working' | 'online' | 'dormant' | 'offline';

/**
 * The presence dot of a bot's avatar, like a contact's status in a chat list: green online, a hollow grey ring dormant, a pulsing accent working, the
 * attention colour with an exclamation needs you, grey and dimmed offline. A fixed-size disc pinned to the avatar's corner: a state change only changes its
 * colour, so nothing moves. The pulse follows the page's motion state (none under reduced motion). `label` is its text, as aria-label and tooltip, so colour is never
 * the only signal.
 *
 * `halo`: an online bot that has sub-sessions or subagents working for it. Its green dot wears a soft ring that breathes, slower and quieter than working's pulse;
 * under reduced motion or on a hidden page the ring stays still.
 */
export function PresenceDot({ state, label, size = 12, className, halo = false }: { state: PresenceDotState; label: string; size?: number; className?: string; halo?: boolean }) {
  const motion = useMotionState();
  const moving = !motion.reducedMotion && motion.pageVisible;
  const pulse = state === 'working' && moving, ringed = halo && state === 'online';
  return <span className={rootClass('orchard-presence-dot', className)} data-presence={state} {...(pulse ? { 'data-pulse': '' } : {})}
    {...(ringed ? { 'data-halo': '' } : {})} {...(ringed && moving ? { 'data-breathe': '' } : {})} role="img" aria-label={label} title={label}
    style={{ '--orchard-presence-size': `${size}px` } as CSSProperties}>
    {state === 'needs_you' ? <svg viewBox="0 0 12 12" width="100%" height="100%" focusable="false" aria-hidden="true"><path d="M6 2.4v4.2" /><circle cx="6" cy="9" r="0.4" /></svg> : null}
  </span>;
}
