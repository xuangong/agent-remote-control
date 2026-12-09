import { describe, expect, it } from 'vitest';
import { checkMission } from './mission-check.js';

// The azurelinux1 tester's mission of 2026-12-09, as the coordinator wrote it: a procedure that keeps long work in the main session.
const PROCEDURAL = `You are the Linux tester for 栗子.
1. Pull the branch.
2. Run pnpm verify, then the component tier.
3. Poll long runs in your own turn until they finish.
4. Report the result.`;
const THREE_PARTS = `Purpose: correct, reproducible verification on Linux and Chromium, and the health of the Linux gate.
How it works: the main session plans, places each tier in a sub-session, checks the evidence and reports; it answers messages at once.
Limits: never change, loosen or skip a test so it passes on Linux; Safari runs only on the Mac.`;

describe('mission check (operating model 2.3)', () => {
  it('finds long work in the main session and a procedure in the tester\'s mission of 2026-12-09', () => {
    expect(checkMission(PROCEDURAL).map(finding => finding.rule)).toEqual(expect.arrayContaining(['runs_long_work_itself', 'procedure', 'missing_part']));
  });
  it('is silent on a mission in three parts whose limits negate the risky words', () => {
    expect(checkMission(THREE_PARTS)).toEqual([]);
  });
  it('finds a test weakened to pass and a simulated platform standing in for Safari', () => {
    expect(checkMission('Purpose: x\nHow it works: skip the flaky tests on Linux.\nLimits: y').map(finding => finding.rule)).toEqual(['weakens_verification']);
    expect(checkMission('Purpose: x\nHow it works: use Docker WebKit for Safari.\nLimits: y').map(finding => finding.rule)).toEqual(['other_platform']);
  });
  it('does not ask guidance for the three parts, and reports each rule once with its first line', () => {
    expect(checkMission('Answer at once.', 'guidance')).toEqual([]);
    const [finding] = checkMission('Run pnpm verify.\nRun git push.', 'guidance');
    expect(finding).toMatchObject({ rule: 'procedure', excerpt: 'Run pnpm verify.' });
  });
});
