import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { HOOK_SIGNATURE_WINDOW_MS } from '@orchardworks/agent-remote-protocol';
import { branchMatches, eventMatches, githubEvent, openSigning, sealSigning, verifyGithub, verifySigned } from './routine-events.js';

// The event sources of a routine (coordination gaps design 6): the signing secret kept sealed, signatures, GitHub's deliveries and the filters. Pure.
const url = 'u'.repeat(43), signing = 's'.repeat(43);
const hmac = (key: string, text: string) => 'sha256=' + createHmac('sha256', key).update(text).digest('hex');

describe('the signing secret', () => {
  it('is kept sealed by a key only the address\'s secret gives', () => {
    const sealed = sealSigning(url, signing);
    expect(sealed).not.toContain(signing);
    expect(sealed).toMatch(/^[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{40,64}\.[A-Za-z0-9_-]{22}$/);
    expect(openSigning(url, sealed)).toBe(signing);
    expect(openSigning('v'.repeat(43), sealed)).toBeUndefined();
    // The tag's first character carries six bits of its first byte; its last carries padding bits that may not change the bytes.
    const tagStart = sealed.lastIndexOf('.') + 1;
    const tampered = sealed.slice(0, tagStart) + (sealed[tagStart] === 'A' ? 'B' : 'A') + sealed.slice(tagStart + 1);
    expect(openSigning(url, tampered)).toBeUndefined();
  });
});

describe('signatures', () => {
  it('takes GitHub\'s X-Hub-Signature-256 over the body, and nothing else', () => {
    const body = '{"zen":"Keep it logically awesome."}';
    expect(verifyGithub(signing, body, hmac(signing, body))).toBe(true);
    expect(verifyGithub(signing, body + ' ', hmac(signing, body))).toBe(false);
    expect(verifyGithub(signing, body, undefined)).toBe(false);
    expect(verifyGithub(signing, body, 'sha256=00')).toBe(false);
  });
  it('takes a signed call\'s signature over its timestamp and body, within five minutes of the Relay\'s clock', () => {
    const body = 'deploy failed', now = 1_765_000_000_000, at = String(Math.floor(now / 1000));
    expect(verifySigned(signing, body, at, hmac(signing, `${at}.${body}`), now)).toBe(true);
    expect(verifySigned(signing, body, at, hmac(signing, `${at}.${body}`), now + HOOK_SIGNATURE_WINDOW_MS + 1000)).toBe(false);
    expect(verifySigned(signing, body, at, hmac(signing, body), now)).toBe(false);
    expect(verifySigned(signing, body, undefined, hmac(signing, `${at}.${body}`), now)).toBe(false);
  });
});

describe('a GitHub delivery', () => {
  it('is reduced to a push\'s repository, branch, commits and pusher; a tag push is no branch push', () => {
    const push = { ref: 'refs/heads/release/1.4', before: 'a'.repeat(40), after: 'b'.repeat(40), repository: { full_name: 'orchard/remote' }, pusher: { name: 'xian' }, commits: Array(500).fill({ message: 'x'.repeat(1000) }) };
    expect(githubEvent('push', JSON.stringify(push))).toEqual({ event: 'push', repository: 'orchard/remote', branch: 'release/1.4', before: 'a'.repeat(40), after: 'b'.repeat(40), pusher: 'xian' });
    expect(githubEvent('push', JSON.stringify({ ...push, ref: 'refs/tags/v1' }))).toBeUndefined();
  });
  it('is reduced to a finished workflow run, and a run that has not finished is none', () => {
    const run = { action: 'completed', repository: { full_name: 'orchard/remote' }, workflow_run: { name: 'CI', head_branch: 'main', head_sha: 'c'.repeat(40), conclusion: 'failure', html_url: 'https://github.com/orchard/remote/actions/runs/1' } };
    expect(githubEvent('workflow_run', JSON.stringify(run))).toEqual({ event: 'workflow_run', repository: 'orchard/remote', workflow: 'CI', branch: 'main', sha: 'c'.repeat(40), conclusion: 'failure', url: 'https://github.com/orchard/remote/actions/runs/1' });
    expect(githubEvent('workflow_run', JSON.stringify({ ...run, action: 'requested' }))).toBeUndefined();
    expect(githubEvent('issues', '{}')).toBeUndefined();
    expect(githubEvent('push', 'not json')).toBeUndefined();
  });
});

describe('the filters', () => {
  const push = { event: 'push' as const, repository: 'o/r', branch: 'release/1.4', before: 'a', after: 'b' };
  const failed = { event: 'workflow_run' as const, repository: 'o/r', workflow: 'CI', branch: 'main', sha: 'c', conclusion: 'failure', url: 'u' };
  it('take a branch by name or glob: * within a segment, ** across them', () => {
    expect(branchMatches(['main'], 'main')).toBe(true);
    expect(branchMatches(['release/*'], 'release/1.4')).toBe(true);
    expect(branchMatches(['release/*'], 'release/1.4/hotfix')).toBe(false);
    expect(branchMatches(['release/**'], 'release/1.4/hotfix')).toBe(true);
    expect(branchMatches(['feat-*'], 'main')).toBe(false);
  });
  it('take the events named (both when none), the branches, the workflows, and failed, cancelled or timed out runs unless others are named', () => {
    expect(eventMatches({ kind: 'event', source: 'github' }, push)).toBe(true);
    expect(eventMatches({ kind: 'event', source: 'github', on: ['workflow_run'] }, push)).toBe(false);
    expect(eventMatches({ kind: 'event', source: 'github', branches: ['main'] }, push)).toBe(false);
    expect(eventMatches({ kind: 'event', source: 'github' }, failed)).toBe(true);
    expect(eventMatches({ kind: 'event', source: 'github' }, { ...failed, conclusion: 'success' })).toBe(false);
    expect(eventMatches({ kind: 'event', source: 'github', conclusions: ['success'] }, { ...failed, conclusion: 'success' })).toBe(true);
    expect(eventMatches({ kind: 'event', source: 'github', workflows: ['Deploy'] }, failed)).toBe(false);
  });
});
