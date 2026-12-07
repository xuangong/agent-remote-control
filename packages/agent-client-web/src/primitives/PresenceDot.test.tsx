// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { render } from '../test/setup.js';
import { stubMotionPort } from '../test/motion-port.js';
import { MotionProvider } from './MotionProvider.js';
import { PresenceDot, type PresenceDotState } from './PresenceDot.js';

const dot = (container: HTMLElement) => container.querySelector<HTMLElement>('.orchard-presence-dot')!;

it.each(['needs_you', 'working', 'online', 'dormant', 'offline'] as PresenceDotState[])('names %s in words, as its accessible name and its tooltip, so colour is never the only signal', async state => {
  const container = await render(<PresenceDot state={state} label={`word of ${state}`} />);
  expect(dot(container).dataset.presence).toBe(state);
  expect(dot(container).getAttribute('role')).toBe('img');
  expect(dot(container).getAttribute('aria-label')).toBe(`word of ${state}`);
  expect(dot(container).getAttribute('title')).toBe(`word of ${state}`);
});

it('draws an exclamation only for needs you, a fixed-size disc for every state', async () => {
  expect(dot(await render(<PresenceDot state="needs_you" label="x" />)).querySelector('svg')).not.toBeNull();
  expect(dot(await render(<PresenceDot state="online" label="x" />)).querySelector('svg')).toBeNull();
  expect(dot(await render(<PresenceDot state="online" label="x" size={10} />)).style.getPropertyValue('--orchard-presence-size')).toBe('10px');
});

it('pulses only while working, motion is allowed and the page is visible', async () => {
  const pulses = async (facts: Parameters<typeof stubMotionPort>[0], state: PresenceDotState = 'working') => {
    const { port } = stubMotionPort(facts);
    return 'pulse' in dot(await render(<MotionProvider port={port}><PresenceDot state={state} label="x" /></MotionProvider>)).dataset;
  };
  expect(await pulses({})).toBe(true);
  expect(await pulses({ reducedMotion: true })).toBe(false);
  expect(await pulses({ pageVisible: false })).toBe(false);
  expect(await pulses({}, 'online')).toBe(false);
  expect('pulse' in dot(await render(<PresenceDot state="working" label="x" />)).dataset).toBe(false);
});

it('wears a halo only when online with work going on for it, breathing only while motion is allowed and the page is visible', async () => {
  const halo = async (facts: Parameters<typeof stubMotionPort>[0], state: PresenceDotState = 'online') => {
    const { port } = stubMotionPort(facts);
    const { dataset } = dot(await render(<MotionProvider port={port}><PresenceDot state={state} label="x" halo /></MotionProvider>));
    return { ring: 'halo' in dataset, breathes: 'breathe' in dataset };
  };
  expect(await halo({})).toEqual({ ring: true, breathes: true });
  expect(await halo({ reducedMotion: true })).toEqual({ ring: true, breathes: false });
  expect(await halo({ pageVisible: false })).toEqual({ ring: true, breathes: false });
  expect(await halo({}, 'working')).toEqual({ ring: false, breathes: false });
  expect(await halo({}, 'dormant')).toEqual({ ring: false, breathes: false });
  expect('halo' in dot(await render(<PresenceDot state="online" label="x" />)).dataset).toBe(false);
});
