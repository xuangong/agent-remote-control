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
  it('reads guidance alone as no mission, and reports each rule once with its first line and its part', () => {
    expect(checkMission(undefined, 'Answer at once.')).toEqual([]);
    const [finding] = checkMission(undefined, 'Run pnpm verify.\nRun git push.');
    expect(finding).toMatchObject({ rule: 'procedure', part: 'guidance', excerpt: 'Run pnpm verify.' });
  });
});

// The first real use on 0.3.45, 2026-12-10: the coordinator set the azurelinux1 tester's mission and guidance in one call. Both findings were false.
const TESTER_MISSION = `Purpose: correct, reproducible verification on Linux and Chromium, and the health of the Linux gate and the reasons for its failures.
Limits: never push main, publish, or change git config or remotes; no sudo; never kill a process by name; never change, loosen or skip a test so it passes on Linux.`;
const TESTER_GUIDANCE = 'Plan in the main session and answer at once; run each tier or investigation in its own sub-session; report the evidence (run, commit, platform).';

describe('mission check calibration: must stay silent', () => {
  it('reads commands named inside a prohibition as limits, not steps (git config in "never … change git config")', () => {
    expect(checkMission(TESTER_MISSION, TESTER_GUIDANCE).filter(finding => finding.rule === 'procedure')).toEqual([]);
    expect(checkMission('Purpose: x\nHow it works: y\nLimits: no git push --force; never npm publish.')).toEqual([]);
  });
  it('judges the three parts across mission and guidance: guidance is the "how it works" part', () => {
    expect(checkMission(TESTER_MISSION, TESTER_GUIDANCE)).toEqual([]);
    // Without the guidance, the mission does lack it.
    expect(checkMission(TESTER_MISSION).map(finding => finding.rule)).toEqual(['missing_part']);
  });
  it('still finds a command given as a step outside a prohibition', () => {
    expect(checkMission('Purpose: x\nHow it works: run pnpm verify after each push.\nLimits: y').map(finding => finding.rule)).toEqual(['procedure']);
  });
});
