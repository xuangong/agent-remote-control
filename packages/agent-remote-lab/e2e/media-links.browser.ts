import { copyFile, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, webkit } from '@playwright/test';
import { build } from 'esbuild';
import { expect, it } from 'vitest';
import { onPreviewCleanup, previewFixture } from '@orchardworks/agent-relay-node/testing/preview-tunnel-fixture';

// Item 106 over the real path: media the agent produced on its computer is read by the Host's file reader, sent through the
// Relay to the signed-in page and played in the in-app viewer; a missing file says so; the page stays usable after each one.
const fixtureFile = (name: string) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));

for (const engine of [webkit, chromium]) for (const width of [390, 1280]) {
  it(`plays a video and audio, shows a picture and names a missing file the Host holds, in ${engine.name()} at ${width}px`, async () => {
    const workspace = await realpath(await mkdtemp(join(tmpdir(), 'arc-media-links-')));
    onPreviewCleanup(() => rm(workspace, { recursive: true, force: true }));
    // Playwright's Chromium builds without H.264 and AAC (as on Linux) play WebM and Ogg; WebKit plays the iPhone's MP4 and M4A.
    const [clip, tone] = engine === chromium ? ['clip.webm', 'tone.ogg'] : ['clip.mp4', 'tone.m4a'];
    await copyFile(fixtureFile(engine === chromium ? 'media-clip.webm' : 'media-clip.mp4'), join(workspace, clip));
    await copyFile(fixtureFile(engine === chromium ? 'media-tone.ogg' : 'media-tone.m4a'), join(workspace, tone));
    await copyFile(fixtureFile('media-preview.jpg'), join(workspace, 'preview.jpg'));
    const css = await readFile(new URL('../../agent-client-web/src/styles.css', import.meta.url), 'utf8');
    let browserScript = '';
    const fixture = await previewFixture({ workspace, servePage: async (request, response) => {
      if (request.url === '/media-test.js') { response.setHeader('content-type', 'application/javascript; charset=utf-8'); response.end(browserScript); return true; }
      if (request.url === '/media-test') {
        response.setHeader('content-type', 'text/html');
        response.end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css} body { margin:0; } .test-stage { height:100dvh; } .test-chat { padding:16px; }</style><div id="root"></div><script src="/media-test.js"></script>`);
        return true;
      }
      return false;
    } });
    // As the agent wrote it: an absolute path with spaces inside the parentheses, relative paths and a file that is gone.
    const markdown = `[▶ Video]( ${workspace}/${clip} ) · [Tone](./${tone}) · [Picture](./preview.jpg) · [Broken](./gone.mp4)\n\n![Inline](./preview.jpg)`;
    const source = `
      import React, { useSyncExternalStore } from 'react';
      import { createRoot } from 'react-dom/client';
      import { AgentReplica, HttpWebSocketTransport, RemoteSessionClient, HttpPreviewClient } from '@orchardworks/agent-client';
      import { MarkdownContent, PreviewWorkspace, PreviewProvider } from '@orchardworks/agent-client-web/react';
      const replica = new AgentReplica();
      const client = new RemoteSessionClient(${JSON.stringify(fixture.agentId)}, new HttpWebSocketTransport(${JSON.stringify(fixture.url + fixture.alice.basePath)}), replica);
      const resolveResource = (locator, source) => client.resolveResource(locator, source);
      const requestResource = async binding => (await client.requestResource(binding.resourceId)).payload.state;
      const previewClient = new HttpPreviewClient(${JSON.stringify(fixture.url + fixture.alice.basePath)});
      function View() {
        const state = useSyncExternalStore(callback => replica.subscribe(callback), () => replica.getState());
        const context = { scopeKey: state.agent.id, bindings: [], resources: state.resources, resolveResource, requestResource };
        return <PreviewProvider client={previewClient} hostId="host" canManage={false} enabled={false}>
          <PreviewWorkspace className="test-stage" resourceScope="session"><div className="test-chat"><textarea aria-label="Conversation input" /><MarkdownContent markdown={${JSON.stringify(markdown)}} resourceContext={context} /></div></PreviewWorkspace>
        </PreviewProvider>;
      }
      const root = createRoot(document.getElementById('root'));
      client.subscribeStatus(status => { if (status === 'ready') root.render(<View />); });
      client.start();
    `;
    const bundled = await build({ stdin: { contents: source, loader: 'tsx', resolveDir: fileURLToPath(new URL('../src/', import.meta.url)) },
      bundle: true, write: false, format: 'iife', platform: 'browser', define: { 'process.env.NODE_ENV': '"production"' } });
    browserScript = bundled.outputFiles[0]!.text;
    const browser = await engine.launch({ headless: true });
    onPreviewCleanup(() => browser.close());
    const phone = width <= 760;
    const page = await browser.newPage({ viewport: { width, height: 800 }, hasTouch: phone, isMobile: phone });
    page.setDefaultTimeout(10_000);
    const separator = fixture.alice.cookie.indexOf('=');
    await page.context().addCookies([{ name: fixture.alice.cookie.slice(0, separator), value: fixture.alice.cookie.slice(separator + 1), url: fixture.url, httpOnly: true, sameSite: 'Strict' }]);
    const errors: string[] = [];
    page.on('pageerror', error => { if (error.message !== 'ResizeObserver loop completed with undelivered notifications.') errors.push(error.message); });
    await page.goto(fixture.url + '/media-test');
    const address = page.url();
    const tap = async (name: string) => { const target = page.getByRole('button', { name, exact: true }); if (phone) await target.tap(); else await target.click(); };
    const usable = async () => {
      expect(page.url()).toBe(address);
      expect(await page.locator('dialog[open]').count()).toBe(0);
      const input = page.getByRole('textbox', { name: 'Conversation input' });
      await input.fill('');
      await input.click();
      await page.keyboard.type('ok');
      expect(await input.inputValue()).toBe('ok');
    };
    const panel = page.getByRole('dialog', { name: 'File preview' });
    const close = async () => { await panel.getByRole('button', { name: 'Close file preview' }).click(); await expect.poll(() => panel.count()).toBe(0); };
    await expect.poll(() => page.getByRole('button', { name: '▶ Video', exact: true }).count()).toBe(1);

    for (const [name, element, label, seconds] of [['▶ Video', 'video', `Video: ${clip}`, 2], ['Tone', 'audio', `Audio: ${tone}`, 1]] as const) {
      await tap(name);
      const player = panel.locator(element);
      await expect.poll(() => player.getAttribute('aria-label')).toBe(label);
      await expect.poll(() => player.evaluate(media => (media as HTMLMediaElement).readyState)).toBeGreaterThanOrEqual(1);
      expect(await player.evaluate(media => Math.round((media as HTMLMediaElement).duration))).toBe(seconds);
      await player.evaluate(media => { (media as HTMLMediaElement).muted = true; return (media as HTMLMediaElement).play(); });
      await expect.poll(() => player.evaluate(media => (media as HTMLMediaElement).currentTime)).toBeGreaterThan(0);
      await close();
      await usable();
    }

    for (const opener of ['Picture', 'Open image: Inline']) {
      await tap(opener);
      const image = page.getByRole('dialog', { name: 'Image preview', exact: true });
      await expect.poll(() => image.locator('img').evaluate(element => (element as HTMLImageElement).naturalWidth)).toBe(320);
      await image.getByRole('button', { name: 'Close image preview' }).click();
      await expect.poll(() => image.count()).toBe(0);
      await usable();
    }

    await tap('Broken');
    await expect.poll(() => panel.getByRole('alert').textContent()).toContain('does not exist');
    await panel.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect.poll(() => panel.getByRole('alert').textContent()).toContain('does not exist');
    await close();
    await usable();
    expect(errors).toEqual([]);
  }, 45_000);
}
