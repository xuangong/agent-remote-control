// @vitest-environment jsdom
import { act } from 'react';
import { expect, it } from 'vitest';
import { render, rerender } from '../test/setup.js';
import { stubMotionPort } from '../test/motion-port.js';
import { avatarFor } from '../theme/avatar.js';
import type { AvatarMood } from '../theme/avatar.js';
import { AssistantAvatar } from './AssistantAvatar.js';
import { MotionProvider } from './MotionProvider.js';

const avatar = (container: HTMLElement) => container.querySelector<HTMLElement>('.orchard-avatar')!;

it('stays still at rest: no SMIL, no flow, no bob, only the attribute that allows a hover flow', async () => {
  const { port } = stubMotionPort();
  const container = await render(<MotionProvider port={port}><AssistantAvatar id="A1" size={40} /></MotionProvider>);
  expect(container.querySelectorAll('animate')).toHaveLength(0);
  expect(avatar(container).dataset).toMatchObject({ shape: avatarFor('A1').shape, lively: '' });
  expect('flow' in avatar(container).dataset || 'bob' in avatar(container).dataset).toBe(false);
});

it.each([
  ['reduced motion', { reducedMotion: true }, 40], ['a hidden page', { pageVisible: false }, 40], ['23 px', {}, 23],
] as const)('is not lively under %s', async (_case, facts, size) => {
  const { port } = stubMotionPort(facts);
  const container = await render(<MotionProvider port={port}><AssistantAvatar id="A1" size={size} mood="working" /></MotionProvider>);
  expect('lively' in avatar(container).dataset || 'bob' in avatar(container).dataset).toBe(false);
});

it('flows once each time work starts or ends, alternating its attribute so the animation starts again; never on the first render', async () => {
  const { port } = stubMotionPort();
  const view = (mood: AvatarMood) => <MotionProvider port={port}><AssistantAvatar id="A1" size={40} mood={mood} /></MotionProvider>;
  const container = await render(view('working'));
  expect(avatar(container).dataset.flow).toBeUndefined();
  await rerender(container, view('idle'));
  expect(avatar(container).dataset.flow).toBe('a');
  await rerender(container, view('idle'));
  expect(avatar(container).dataset.flow).toBe('a');
  await rerender(container, view('working'));
  expect(avatar(container).dataset.flow).toBe('b');
});

it('stops bobbing when the page is hidden and bobs again when it is visible', async () => {
  const motion = stubMotionPort();
  const container = await render(<MotionProvider port={motion.port}><AssistantAvatar id="A1" size={40} mood="working" /></MotionProvider>);
  expect(avatar(container).hasAttribute('data-bob')).toBe(true);
  await act(async () => motion.set({ pageVisible: false }));
  expect(avatar(container).hasAttribute('data-bob')).toBe(false);
  await act(async () => motion.set({ pageVisible: true }));
  expect(avatar(container).hasAttribute('data-bob')).toBe(true);
});

it('stops moving when it leaves the screen or loses its box, and moves again when it comes back', async () => {
  const observers: { callback: IntersectionObserverCallback; targets: Element[] }[] = [];
  const original = globalThis.IntersectionObserver;
  globalThis.IntersectionObserver = class {
    readonly targets: Element[] = [];
    constructor(callback: IntersectionObserverCallback) { observers.push({ callback, targets: this.targets }); }
    observe(target: Element) { this.targets.push(target); }
    unobserve(target: Element) { this.targets.splice(this.targets.indexOf(target), 1); }
    disconnect() {}
  } as unknown as typeof IntersectionObserver;
  try {
    const { port } = stubMotionPort();
    const container = await render(<MotionProvider port={port}><AssistantAvatar id="A1" size={40} mood="working" /></MotionProvider>);
    const report = async (isIntersecting: boolean) => act(async () => {
      for (const { callback, targets } of observers) callback(targets.map(target => ({ target, isIntersecting }) as IntersectionObserverEntry), {} as IntersectionObserver);
    });
    await report(false);
    expect('bob' in avatar(container).dataset || 'lively' in avatar(container).dataset).toBe(false);
    await report(true);
    expect(avatar(container).dataset).toMatchObject({ bob: '', lively: '' });
  } finally {
    globalThis.IntersectionObserver = original;
  }
});

it('stays still without a provider', async () => {
  const container = await render(<AssistantAvatar id="A1" size={84} mood="working" />);
  expect(avatar(container).hasAttribute('data-lively')).toBe(false);
  expect(avatar(container).hasAttribute('data-bob')).toBe(false);
});

it('turns grey and still when resting', async () => {
  const { port } = stubMotionPort();
  const container = await render(<MotionProvider port={port}><AssistantAvatar id="A1" size={40} mood="resting" /></MotionProvider>);
  expect(avatar(container).dataset.mood).toBe('resting');
  expect(container.querySelector<SVGPathElement>('.orchard-avatar-body')!.style.fill).toBe('var(--orchard-avatar-resting)');
  expect(avatar(container).hasAttribute('data-lively')).toBe(false);
});

it('pops once when it comes to need you, not again on a render with the same mood', async () => {
  const { port } = stubMotionPort();
  const view = (mood: AvatarMood) => <MotionProvider port={port}><AssistantAvatar id="A1" size={40} mood={mood} /></MotionProvider>;
  const container = await render(view('idle'));
  expect(avatar(container).hasAttribute('data-pop')).toBe(false);
  await rerender(container, view('needs_you'));
  expect(avatar(container).dataset.pop).toBe('1');
  await rerender(container, view('needs_you'));
  expect(avatar(container).dataset.pop).toBe('1');
  await rerender(container, view('idle'));
  await rerender(container, view('needs_you'));
  expect(avatar(container).dataset.pop).toBe('2');
});

it('draws a stored picture: its shape and colour win', async () => {
  const container = await render(<AssistantAvatar id="A1" size={40} picture={{ shape: 'triangle', color: '#123456', gaze: 2 }} />);
  expect(avatar(container).dataset.shape).toBe('triangle');
  expect(container.querySelector<SVGPathElement>('.orchard-avatar-body')!.style.fill).toBe('#123456');
});

it('is hidden from assistive technology unless a label names it', async () => {
  const hidden = await render(<AssistantAvatar id="A1" size={40} />);
  expect(avatar(hidden).getAttribute('aria-hidden')).toBe('true');
  expect(avatar(hidden).hasAttribute('role')).toBe(false);
  const named = await render(<AssistantAvatar id="A1" size={40} label="Chief" />);
  expect(avatar(named).getAttribute('role')).toBe('img');
  expect(avatar(named).getAttribute('aria-label')).toBe('Chief');
  expect(avatar(named).hasAttribute('aria-hidden')).toBe(false);
});

it('draws a sub-session filled lightly and outlined and a subagent outlined only, each with its badge from 20 px, and a bot unchanged', async () => {
  const body = (container: HTMLElement) => container.querySelector<SVGPathElement>('.orchard-avatar-body')!.style;
  const bot = await render(<AssistantAvatar id="A1" size={24} />);
  expect([avatar(bot).dataset.kind, body(bot).stroke, bot.querySelector('.orchard-avatar-badge')]).toEqual([undefined, '', null]);
  const sub = await render(<AssistantAvatar id="A1" size={24} kind="sub_session" />);
  expect(avatar(sub).dataset.kind).toBe('sub_session');
  expect(body(sub).fill).toContain('color-mix');
  expect(body(sub).stroke).toBe(body(bot).fill);
  expect(sub.querySelector('.orchard-avatar-badge')?.getAttribute('data-badge')).toBe('sub_session');
  const agent = await render(<AssistantAvatar id="A1" size={24} kind="subagent" />);
  expect([body(agent).fill, body(agent).stroke]).toEqual(['none', body(bot).fill]);
  expect(agent.querySelector('.orchard-avatar-badge')?.getAttribute('data-badge')).toBe('subagent');
  const small = await render(<AssistantAvatar id="A1" size={16} kind="subagent" />);
  expect(small.querySelector('.orchard-avatar-badge')).toBeNull();
});
