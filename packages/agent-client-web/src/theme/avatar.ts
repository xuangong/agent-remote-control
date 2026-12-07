/**
 * Assistant avatars: a flat soft shape in one palette colour with two dark oval eyes looking one of six ways. A recipe is
 * a pure function of the assistant's id (its bot view id), so every device draws the same avatar; a stored picture
 * overrides it field by field. Pure: no DOM, clock or random numbers.
 */
import type { BotPicture } from '@orchardworks/agent-remote-protocol';
import { avatarPalette } from './tokens.js';

export type AvatarShape = 'circle' | 'squircle' | 'triangle' | 'sideways';
/** Up-left, up-right, left, right, down-left, down-right. */
export type AvatarGaze = 0 | 1 | 2 | 3 | 4 | 5;
export interface AvatarRecipe { shape: AvatarShape; color: string; gaze: AvatarGaze }
export type AvatarMood = 'idle' | 'working' | 'needs_you' | 'resting';

export const avatarShapeNames: readonly AvatarShape[] = ['circle', 'squircle', 'triangle', 'sideways'];
export const avatarGazes: readonly AvatarGaze[] = [0, 1, 2, 3, 4, 5];
/** The eye's ellipse radii in the 64-unit viewBox. */
export const avatarEye = { rx: 3.6, ry: 6.2 } as const;
/** How far the eyes move from the shape's centre for each gaze, so an assistant always looks somewhere. */
export const gazeOffsets: Readonly<Record<AvatarGaze, readonly [number, number]>> = {
  0: [-5.5, -5], 1: [5.5, -5], 2: [-7.5, 0], 3: [7.5, 0], 4: [-5.5, 5], 5: [5.5, 5],
};

export interface AvatarShapeDrawing {
  base: string;
  /** The eye centres before the optical scale and the gaze offset. */
  eyes: readonly [readonly [number, number], readonly [number, number]];
  /** Scale about `centroid` that gives the shape the circle's filled area, so every shape weighs the same at one size. */
  optical: { scale: number; centroid: readonly [number, number] };
  /** The largest eye offset along each axis that keeps both eyes inside the outline. */
  gazeReach: readonly [number, number];
}

/**
 * 64 × 64 path data, absolute M, C and Z only: the outline, and the eye centres before the optical scale and the gaze offset.
 */
export const avatarShapes: Readonly<Record<AvatarShape, AvatarShapeDrawing>> = {
  circle: {
    base: 'M32 7C46 7 57 18 57 32C57 46 46 57 32 57C18 57 7 46 7 32C7 18 18 7 32 7Z',
    eyes: [[26, 32], [38, 32]],
    optical: { scale: 1, centroid: [32, 32] },
    gazeReach: [14, 17],
  },
  squircle: {
    base: 'M33 8C50 8 56 15 56 32C56 50 49 56 31 56C14 56 8 49 8 31C8 14 15 8 33 8Z',
    eyes: [[26, 32], [38, 32]],
    optical: { scale: 1, centroid: [32, 32] },
    gazeReach: [13, 16],
  },
  triangle: {
    base: 'M45 30C52 43 52 55 32 55C12 55 12 43 19 30C26 17 38 17 45 30Z',
    eyes: [[27, 39], [37, 39]],
    optical: { scale: 1.458, centroid: [32, 39.05] },
    gazeReach: [12, 15],
  },
  sideways: {
    base: 'M12 14C12 6 20 6 28 10C44 18 56 24 56 32C56 40 44 46 28 54C20 58 12 58 12 50C12 38 12 26 12 14Z',
    eyes: [[25, 32], [35, 32]],
    optical: { scale: 1.13, centroid: [29.73, 32] },
    gazeReach: [10, 13],
  },
};

/** FNV-1a, 32 bits, over the id's UTF-16 code units. */
function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}
/** An independent 32-bit value from the hash for each field (`lane`), through the murmur3 finalizer. */
function lane(hash: number, index: number): number {
  let value = (hash + Math.imul(index, 0x9e3779b9)) >>> 0;
  value = Math.imul(value ^ (value >>> 16), 0x85ebca6b) >>> 0;
  value = Math.imul(value ^ (value >>> 13), 0xc2b2ae35) >>> 0;
  return (value ^ (value >>> 16)) >>> 0;
}

/** The avatar an id gets without a stored picture. */
export function avatarFor(id: string): AvatarRecipe {
  const hash = fnv1a(id);
  return {
    shape: avatarShapeNames[lane(hash, 1) % avatarShapeNames.length]!,
    color: avatarPalette[lane(hash, 2) % avatarPalette.length]!.value,
    gaze: avatarGazes[lane(hash, 3) % avatarGazes.length]!,
  };
}

/** The avatar with a stored picture: each stored field wins; an absent gaze comes from the id. */
export function avatarWith(id: string, picture: BotPicture | undefined): AvatarRecipe {
  const generated = avatarFor(id);
  if (!picture) return generated;
  // A picture from storage or another build may not match the schema; each field that does not is the id's own.
  return {
    ...generated,
    ...(avatarShapeNames.includes(picture.shape) ? { shape: picture.shape } : {}),
    ...(/^#[0-9a-f]{6}$/i.test(picture.color) ? { color: picture.color.toLowerCase() } : {}),
    ...(avatarGazes.includes(picture.gaze as AvatarGaze) ? { gaze: picture.gaze as AvatarGaze } : {}),
  };
}

/** The first shape and colour pair, from the id's own, that no avatar in `taken` uses; the id's own when all 32 are taken. */
export function distinctAvatar(id: string, taken: readonly Pick<AvatarRecipe, 'shape' | 'color'>[]): AvatarRecipe {
  const generated = avatarFor(id);
  const used = new Set(taken.map(pair => `${pair.shape}/${pair.color.toLowerCase()}`));
  const colors = avatarPalette.map(entry => entry.value);
  const count = avatarShapeNames.length * colors.length;
  const start = avatarShapeNames.indexOf(generated.shape) * colors.length + colors.indexOf(generated.color);
  for (let step = 0; step < count; step++) {
    const index = (start + step) % count;
    const shape = avatarShapeNames[Math.floor(index / colors.length)]!, color = colors[index % colors.length]!;
    if (!used.has(`${shape}/${color}`)) return { ...generated, shape, color };
  }
  return generated;
}

/** The SVG transform that applies a shape's optical scale about its centroid. */
export function avatarOpticalTransform(shape: AvatarShape): string {
  const { scale, centroid: [x, y] } = avatarShapes[shape].optical;
  return `translate(${x} ${y}) scale(${scale}) translate(${-x} ${-y})`;
}

/** The two eye centres of a recipe, in the 64-unit viewBox: scaled with the shape, then moved by the gaze within its reach. */
export function avatarEyes(shape: AvatarShape, gaze: AvatarGaze): readonly [readonly [number, number], readonly [number, number]] {
  const { eyes, optical: { scale, centroid }, gazeReach } = avatarShapes[shape];
  const [dx, dy] = gazeOffsets[gaze];
  const moveX = Math.max(-gazeReach[0], Math.min(gazeReach[0], dx)), moveY = Math.max(-gazeReach[1], Math.min(gazeReach[1], dy));
  const place = ([x, y]: readonly [number, number]): readonly [number, number] =>
    [centroid[0] + (x - centroid[0]) * scale + moveX, centroid[1] + (y - centroid[1]) * scale + moveY];
  return [place(eyes[0]), place(eyes[1])];
}
