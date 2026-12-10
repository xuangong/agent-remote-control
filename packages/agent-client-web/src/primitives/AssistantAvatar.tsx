import { useEffect, useRef, useState, type CSSProperties } from 'react';
import type { BotPicture } from '@orchardworks/agent-remote-protocol';
import { avatarEye, avatarEyes, avatarOpticalTransform, avatarShapes, avatarWith, type AvatarMood } from '../theme/avatar.js';
import { avatarMotion, flowsOnMoodChange } from '../theme/motion.js';
import { rootClass } from './classes.js';
import { useMotionState } from './MotionProvider.js';
import { useOnScreen } from './useOnScreen.js';

/**
 * An assistant's avatar: its shape and colour with two eyes, from its id or its stored picture. It is still at rest. Its shape
 * squashes softly once (the flow) when its bot starts or stops working and on hover; a working one bobs; one that needs you pops
 * once; a resting one is grey. Every motion is a CSS transform on the root or its SVG, which the compositor plays without
 * layout or paint, and none runs while the avatar is off screen or in a hidden view. Decorative unless a `label` names it.
 *
 * `kind` draws the bot's own work with its bot's recipe: a sub-session filled with the colour mixed into the surface and outlined in it, a
 * subagent outlined only. From 20 px each carries its badge at the bottom right (a branch, a spark); smaller, the body alone says the kind.
 */
export type AvatarKind = 'bot' | 'sub_session' | 'subagent';
const BADGE_MIN_SIZE = 20;
export function AssistantAvatar({ id, picture, size, mood = 'idle', label, className, kind = 'bot' }: {
  id: string; picture?: BotPicture; size: number; mood?: AvatarMood; label?: string; className?: string; kind?: AvatarKind;
}) {
  const recipe = avatarWith(id, picture);
  const root = useRef<HTMLSpanElement>(null);
  const state = useMotionState();
  const onScreen = useOnScreen(root, avatarMotion({ ...state, size, mood }).lively);
  const motion = avatarMotion({ ...state, size, mood, onScreen });
  const shape = avatarShapes[recipe.shape];
  const eyes = avatarEyes(recipe.shape, recipe.gaze);
  // The pop plays once each time the mood becomes needs_you; a render with the same mood keeps the same attribute.
  // The flow plays once on each start or end of work; its attribute alternates so the same CSS animation starts again.
  const [pops, setPops] = useState(0);
  const [flows, setFlows] = useState(0);
  const previous = useRef<AvatarMood | undefined>(undefined);
  useEffect(() => {
    if (mood === 'needs_you' && previous.current !== 'needs_you') setPops(count => count + 1);
    if (flowsOnMoodChange(previous.current, mood)) setFlows(count => count + 1);
    previous.current = mood;
  }, [mood]);
  return <span ref={root} className={rootClass('orchard-avatar', className)} {...(kind !== 'bot' ? { 'data-kind': kind } : {})}
    data-shape={recipe.shape} data-mood={mood} {...(motion.lively ? { 'data-lively': '' } : {})} {...(motion.bob ? { 'data-bob': '' } : {})}
    {...(motion.pop && pops > 0 ? { 'data-pop': String(pops) } : {})} {...(motion.lively && flows > 0 ? { 'data-flow': flows % 2 ? 'a' : 'b' } : {})}
    style={{ '--orchard-avatar-size': `${size}px` } as CSSProperties}
    {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}>
    <svg viewBox="0 0 64 64" width={size} height={size} focusable="false" aria-hidden="true">
      <path className="orchard-avatar-body" d={shape.base} transform={avatarOpticalTransform(recipe.shape)} style={bodyStyle(kind, motion.grey ? 'var(--orchard-avatar-resting)' : recipe.color)} />
      {eyes.map(([cx, cy], index) => <ellipse key={index} className="orchard-avatar-eye" cx={cx} cy={cy} rx={avatarEye.rx} ry={avatarEye.ry} />)}
      {kind !== 'bot' && size >= BADGE_MIN_SIZE ? <g className="orchard-avatar-badge" data-badge={kind} transform="translate(51 51) scale(1.25)">
        <circle r="10.5" className="orchard-avatar-badge-ring" /><circle r="9" className="orchard-avatar-badge-fill" />
        {kind === 'sub_session'
          ? <><path d="M-3 -4V4M-3 0C-3 -3 3 -2 3 -5" className="orchard-avatar-badge-line" /><circle cx="3" cy="-5" r="1.4" className="orchard-avatar-badge-dot" /></>
          : <path d="M0 -5L1.4 -1.4L5 0L1.4 1.4L0 5L-1.4 1.4L-5 0L-1.4 -1.4Z" className="orchard-avatar-badge-dot" />}
      </g> : null}
    </svg>
  </span>;
}

/** How a body is drawn for its kind: a bot filled; a sub-session filled lightly and outlined; a subagent outlined only. */
function bodyStyle(kind: AvatarKind, color: string): CSSProperties {
  if (kind === 'sub_session') return { fill: `color-mix(in srgb, ${color} 45%, var(--orchard-surface))`, stroke: color, strokeWidth: 3 };
  if (kind === 'subagent') return { fill: 'none', stroke: color, strokeWidth: 4.5 };
  return { fill: color };
}
