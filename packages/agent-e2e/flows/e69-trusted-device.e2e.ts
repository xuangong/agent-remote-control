// E69 uses a durable hosted login and real uplink. Only local consent and the native executable port are scripted.
import { expect, it } from 'vitest';
import { startStack } from '@orchardworks/agent-e2e/stack';
import { launchBrowser } from './browser.js';
import { openComputer, openComputerTab, openSettings, showsText } from './page.js';

it('E69: trust once, change programs after recent login lapses, then revoke the browser', async () => {
  const changes: unknown[] = [];
  const codes: string[] = [];
  let approve!: (value: boolean) => void;
  const stack = await startStack({ signIn: { automaticSignIn: true }, providerId: 'codex', displayName: 'Codex',
    deviceTrust: { changes, confirm: code => { codes.push(code); return new Promise(resolve => { approve = resolve; }); } },
    sessions: { work: { title: 'Work', history: [{ role: 'user', text: 'Started' }] } } });
  const browser = await launchBrowser();
  const page = await browser.newPage({ serviceWorkers: 'block' });
  page.setDefaultTimeout(5000);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const security = async () => {
    await openSettings(page, 'Account and about');
    await page.locator('.lab-setting-row').filter({ hasText: 'Security' }).getByRole('button').click();
  };
  const proofs: string[] = [];
  page.on('request', request => { if (request.url().endsWith('/trusted-devices/finish')) proofs.push(request.postData()!); });
  try {
    await page.goto(stack.sessionUrl('work'));
    await page.getByRole('link', { name: 'Sign in', exact: true }).click();
    await showsText(page, 'Started', 10000);
    await security();
    await button('Trust this browser').click();
    await expect.poll(() => codes.length).toBe(1);
    await showsText(page, codes[0]!, 2000);
    approve(true);
    await button('Revoke trust').waitFor();
    stack.gateway!.ageLogin();
    expect(await page.evaluate(() => fetch('/auth/refresh', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }).then(r => r.ok))).toBe(true);
    expect(await page.evaluate(async () => (await (await fetch('/auth/sessions')).json()).recentAuthentication)).toBe(false);
    await button('Back to conversation').click();
    await openSettings(page, 'Computers');
    await openComputer(page, 'E2E Host');
    await openComputerTab(page, 'Coding agents');
    for (const path of ['/fixture/one', '/fixture/two']) {
      await button('Choose the program for Codex').click();
      await page.getByRole('dialog').getByRole('textbox').fill(path);
      await button('Use this path').click();
      await page.getByRole('dialog').waitFor({ state: 'hidden' });
    }
    expect(changes).toEqual(['/fixture/one', '/fixture/two'].map(path => ({ providerId: 'codex', revision: 'r1', path })));
    expect(codes).toHaveLength(1);
    expect(proofs).toHaveLength(3);
    const replay = () => page.evaluate(async proof => (await fetch('/auth/trusted-devices/finish', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: proof,
    })).status, proofs[2]!);
    expect(await replay()).toBe(403);
    await page.goto(stack.sessionUrl('work'));
    await security();
    await button('Revoke trust').click();
    await button('Trust this browser').waitFor();
    expect(await button('Trust this browser').isDisabled()).toBe(true);
    expect(await replay()).toBe(403);
    expect(changes).toHaveLength(2);
  } finally { await browser.close(); await stack.close(); }
});
