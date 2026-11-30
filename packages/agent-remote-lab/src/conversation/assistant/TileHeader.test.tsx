import { expect, it } from 'vitest';
import { render } from '../../test/setup.js';
import { TileHeader } from './TileHeader.js';

const facts = { activity: 'idle' as const, asleep: false, waitingToSend: false };
const header = (props: Partial<Parameters<typeof TileHeader>[0]> = {}) => render(<TileHeader name="Tofu" avatar={<svg data-avatar="" />} title={<strong className="lab-primary-title">Fix the build</strong>}
  facts={facts} detailsOpen={false} detailsId="details" onToggleDetails={() => {}} menu={<button type="button" className="lab-session-heading-actions-trigger">More</button>} {...props} />);

it('has an avatar, the name, one status chip and one menu in its first row, and nothing else', async () => {
  const container = await header();
  const row = container.querySelector('.lab-tile-line')!;
  expect([...row.children].map(child => child.className.split(' ')[0])).toEqual(['lab-tile-who', 'lab-tile-chip']);
  expect(row.querySelector('.lab-tile-avatar [data-avatar]')).not.toBeNull();
  expect(row.querySelector('.lab-tile-name')!.textContent).toBe('Tofu');
  expect(container.querySelectorAll('.orchard-badge')).toHaveLength(1);
  expect(container.querySelectorAll('.lab-session-heading-actions-trigger')).toHaveLength(1);
  expect(container.querySelector('.lab-tile-sentence')).toBeNull();
});

it('says the state in a word on the chip and keeps the sentence for its tooltip', async () => {
  const working = await header({ facts: { ...facts, activity: 'running' } });
  expect(working.querySelector('.lab-tile-chip')!.textContent).toBe('Working');
  expect(working.querySelector('.lab-tile-chip')!.getAttribute('title')).toBe('Working on it');
  const waiting = await header({ facts: { ...facts, activity: 'waiting' } });
  expect(waiting.querySelector('.lab-tile-chip .orchard-badge')!.getAttribute('data-tone')).toBe('warning');
  expect(waiting.querySelector('.lab-tile-chip')!.textContent).toBe('Needs you');
  const idle = await header();
  expect(idle.querySelector('.lab-tile-chip')!.textContent).toBe('Idle');
});

it('says Ended for a conversation that has ended', async () => {
  const container = await header({ ended: true });
  expect(container.querySelector('.lab-tile-chip')!.textContent).toBe('Ended');
});

it('shows the goal on the one chip while the assistant has nothing more urgent to say', async () => {
  const goal = { objective: 'ship', status: 'complete' as const, actions: [] };
  const quiet = await header({ goal });
  expect(quiet.querySelectorAll('.orchard-badge')).toHaveLength(1);
  expect(quiet.querySelector('[data-goal-badge]')!.textContent).toBe('Goal done');
  const busy = await header({ goal, facts: { ...facts, activity: 'waiting' } });
  expect(busy.querySelectorAll('.orchard-badge')).toHaveLength(1);
  expect(busy.querySelector('.lab-tile-chip')!.textContent).toBe('Needs you');
  expect(busy.querySelector('[data-goal-badge]')).toBeNull();
});

it('puts the session title in a line of its own under the first row', async () => {
  const container = await header();
  expect(container.querySelector('.lab-tile-subtitle')!.textContent).toBe('Fix the build');
  expect(container.querySelector('.lab-tile-line')!.contains(container.querySelector('.lab-tile-subtitle'))).toBe(false);
});
