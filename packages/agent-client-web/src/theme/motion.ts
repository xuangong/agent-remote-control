/**
 * When avatars and the mark move. Motion stops under reduced motion, on a hidden page and below a size threshold;
 * a resting avatar is grey whatever the motion. Pure: the facts come from the MotionProvider's port.
 */
import type { AvatarMood } from './avatar.js';

export interface MotionFacts { reducedMotion: boolean; pageVisible: boolean; size: number; mood: AvatarMood }
/**
 * `lively`: the avatar may play its one-shot flow, a soft squash of the whole shape, when its bot starts or stops working and on hover;
 * nothing moves continuously except a working avatar's bob. Every motion is a transform, so the compositor plays it without layout or paint.
 */
export interface AvatarMotion { lively: boolean; bob: boolean; pop: boolean; grey: boolean }

/** Avatars smaller than this many pixels never move. */
export const AVATAR_MOTION_MIN_SIZE = 24;
/** The mark is static at this many pixels and below. */
export const MARK_STATIC_MAX_SIZE = 32;

/** The device's motion choice: follow the system (absent or unknown), or always reduce. */
export type MotionChoice = 'system' | 'reduce';
/** The localStorage key of the choice, per device; a display choice, so clearing conversations keeps it. */
export const MOTION_STORAGE_KEY = 'agent-remote:motion';

export function readMotionChoice(stored: string | null | undefined): MotionChoice {
  return stored === 'reduce' ? 'reduce' : 'system';
}

/** Motion is reduced when the system asks for it or the device's choice does; the choice cannot add motion the system refused. */
export function reducesMotion(choice: MotionChoice, system: boolean): boolean {
  return system || choice === 'reduce';
}

/** `onScreen`: the avatar has a box inside the viewport; one without a box (a hidden view) or off screen never moves. */
export function avatarMotion({ reducedMotion, pageVisible, size, mood, onScreen = true }: MotionFacts & { onScreen?: boolean }): AvatarMotion {
  const moving = !reducedMotion && pageVisible && onScreen && size >= AVATAR_MOTION_MIN_SIZE && mood !== 'resting';
  return { lively: moving, bob: moving && mood === 'working', pop: moving && mood === 'needs_you', grey: mood === 'resting' };
}

/** Whether a mood change plays the one-shot flow: a bot that starts working, or stops and hands back. Never on the first render. */
export function flowsOnMoodChange(previous: AvatarMood | undefined, next: AvatarMood): boolean {
  return previous !== undefined && previous !== next && (previous === 'working' || next === 'working');
}

/** The mark glances and sways once when it appears and again on hover, then rests; it never loops. */
export function markMotion({ reducedMotion, pageVisible, size }: Omit<MotionFacts, 'mood'>): { glance: boolean; sway: boolean } {
  const moving = !reducedMotion && pageVisible && size > MARK_STATIC_MAX_SIZE;
  return { glance: moving, sway: moving };
}
