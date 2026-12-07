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
 */
export function AssistantAvatar({ id, picture, size, mood = 'idle', label, className }: {
  id: string; picture?: BotPicture; size: number; mood?: AvatarMood; label?: string; className?: string;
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
  return <span ref={root} className={rootClass('orchard-avatar', className)}
    data-shape={recipe.shape} data-mood={mood} {...(motion.lively ? { 'data-lively': '' } : {})} {...(motion.bob ? { 'data-bob': '' } : {})}
    {...(motion.pop && pops > 0 ? { 'data-pop': String(pops) } : {})} {...(motion.lively && flows > 0 ? { 'data-flow': flows % 2 ? 'a' : 'b' } : {})}
    style={{ '--orchard-avatar-size': `${size}px` } as CSSProperties}
    {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}>
    <svg viewBox="0 0 64 64" width={size} height={size} focusable="false" aria-hidden="true">
      <path className="orchard-avatar-body" d={shape.base} transform={avatarOpticalTransform(recipe.shape)} style={{ fill: motion.grey ? 'var(--orchard-avatar-resting)' : recipe.color }} />
      {eyes.map(([cx, cy], index) => <ellipse key={index} className="orchard-avatar-eye" cx={cx} cy={cy} rx={avatarEye.rx} ry={avatarEye.ry} />)}
    </svg>
  </span>;
}
