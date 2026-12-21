import { appendFile, copyFile, mkdtemp, readFile, realpath, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, webkit, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { bundleFixturePage } from './fixture-bundle.js';
import { expect, it } from 'vitest';
import { controllerContentSecurityPolicy } from '@orchardworks/agent-relay-core';
import { onPreviewCleanup, previewFixture } from '@orchardworks/agent-relay-node/testing/preview-tunnel-fixture';

// Item 106 over the real path: media the agent produced on its computer is read by the Host's file reader in parts, sent through
// the Relay to the signed-in page under the website's own content policy, and played in the in-app viewer. With the app's
// service worker a 100 MB video starts after its first parts; without one it downloads first, with its progress. A picture
// opens the image viewer, a missing file says so, and the page stays usable after each one. The worker is the app's own
// (`app-shell/service-worker.ts`, with its static routes), built here with an empty shell; where it lives in the app and the
// viewer in Bot mode is E60's, on the built Workbench.
const fixtureFile = (name: string) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));
const MiB = 1024 * 1024;

/**
 * Playwright's Chromium builds without H.264 and AAC (as on Linux) play WebM and Ogg; WebKit plays the iPhone's MP4 and M4A. The
 * names the message links, by engine.
 */
const names = (engine: typeof webkit) => engine === chromium
  ? { clip: 'clip.webm', tone: 'tone.ogg', film: 'film.webm', short: 'short.webm', long: 'long.webm', huge: 'huge.webm' }
  : { clip: 'clip.mp4', tone: 'tone.m4a', film: 'film.mp4', short: 'short.mp4', long: 'long.mp4', huge: 'huge.mp4' };

/**
 * Keep the WebM seek index at EOF, as in the original clip. With a large Void after the index, Chromium can scan
 * all the padding during a seek even on a plain HTTP Range server. Move the Cues intact and update their SeekPosition.
 * This fixture has a two-byte position. Borrow two bytes from the Void immediately following the SeekHead to widen it
 * without moving any tracks or clusters. Reject a different layout instead of corrupting the clip.
 */
function moveWebmCues(clip: Buffer, size: number): { prefix: Buffer; cues: Buffer } {
  const segment = clip.indexOf(Buffer.from('1853806701', 'hex')) + 12;
  const seekHead = clip.indexOf(Buffer.from('114d9b74ba', 'hex'));
  const cueEntry = Buffer.from('4dbb8c53ab841c53bb6b53ac82', 'hex');
  const entry = clip.indexOf(cueEntry);
  const position = entry + cueEntry.length;
  const padding = position + 2;
  const index = clip.lastIndexOf(Buffer.from('1c53bb6b', 'hex'));
  if (segment < 12 || seekHead !== segment || entry < segment || padding !== seekHead + 5 + (clip[seekHead + 4]! & 0x7f) ||
    !clip.subarray(padding, padding + 9).equals(Buffer.from('ec0100000000000059', 'hex')) ||
    index !== segment + clip.readUInt16BE(position)) throw new Error('Unexpected WebM seek index layout.');
  const cues = clip.subarray(index);
  clip.writeBigUInt64BE((1n << 56n) | BigInt(size - segment), segment - 8);
  // These single-byte EBML sizes retain their leading marker bit.
  clip[seekHead + 4]! += 2;
  clip[entry + 2]! += 2;
  clip[position - 1]! += 2;
  clip.copy(clip, padding + 2, padding, padding + 9);
  clip[padding + 10]! -= 2;
  clip.writeUInt32BE(size - cues.length - segment, position);
  return { prefix: clip.subarray(0, index), cues };
}

/** A sparse file of the requested size with the original audio and video, padded by a WebM Void or MP4 free box. */
async function paddedVideo(path: string, size: number, webm: boolean) {
  const clip = await readFile(fixtureFile(webm ? 'media-clip.webm' : 'media-clip.mp4'));
  if (webm) {
    const { prefix, cues } = moveWebmCues(clip, size);
    const header = Buffer.alloc(9);
    header[0] = 0xec;
    header.writeBigUInt64BE((1n << 56n) | BigInt(size - clip.length - header.length), 1);
    await writeFile(path, Buffer.concat([prefix, header]));
    await truncate(path, size - cues.length);
    await appendFile(path, cues);
  } else {
    const header = Buffer.alloc(8);
    header.writeUInt32BE(size - clip.byteLength, 0);
    header.write('free', 4, 'latin1');
    await writeFile(path, Buffer.concat([clip, header]));
    await truncate(path, size);
  }
}

async function open(engine: typeof webkit, width: number, streaming: boolean) {
  const workspace = await realpath(await mkdtemp(join(tmpdir(), 'arc-media-links-')));
  onPreviewCleanup(() => rm(workspace, { recursive: true, force: true }));
  const named = names(engine);
  const webm = engine === chromium;
  await copyFile(fixtureFile(webm ? 'media-clip.webm' : 'media-clip.mp4'), join(workspace, named.clip));
  await copyFile(fixtureFile(webm ? 'media-tone.ogg' : 'media-tone.m4a'), join(workspace, named.tone));
  await copyFile(fixtureFile('media-preview.jpg'), join(workspace, 'preview.jpg'));
  await paddedVideo(join(workspace, named.film), 100 * MiB, webm);
  await paddedVideo(join(workspace, named.short), 12 * MiB, webm);
  // Over what a page downloads whole where nothing streams, and over what the Host streams at all.
  await paddedVideo(join(workspace, named.long), 70 * MiB, webm);
  await paddedVideo(join(workspace, named.huge), 512 * MiB + 1, webm);
  const css = await readFile(new URL('../../agent-client-web/src/styles.css', import.meta.url), 'utf8');
  const scripts: Record<string, string> = {};
  const fixture = await previewFixture({ workspace, servePage: async (request, response) => {
    const path = request.url?.split('?')[0] ?? '';
    if (path === '/media-test.js' || path === '/sw.js') {
      response.setHeader('content-type', 'application/javascript; charset=utf-8'); response.setHeader('cache-control', 'no-store');
      response.end(scripts[path]); return true;
    }
    // The page the worker's install stores as the app's shell.
    if (path === '/') { response.setHeader('content-type', 'text/html'); response.end('<!doctype html><title>Shell</title>'); return true; }
    if (path === '/media-test') {
      response.setHeader('content-type', 'text/html');
      response.setHeader('content-security-policy', controllerContentSecurityPolicy(fixture.url));
      response.end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/media-test.css"><div id="root"></div><script src="/media-test.js"></script>`);
      return true;
    }
    if (path === '/media-test.css') { response.setHeader('content-type', 'text/css'); response.end(`${css} body { margin:0; } .test-stage { height:100dvh; } .test-chat { padding:16px; }`); return true; }
    return false;
  } });
  // As the agent wrote it: an absolute path with spaces inside the parentheses, relative paths and a file that is gone.
  const markdown = `[▶ Film]( ${workspace}/${named.film} ) · [Short](./${named.short}) · [Clip](./${named.clip}) · [Tone](./${named.tone}) · [Picture](./preview.jpg) · [Long](./${named.long}) · [Huge](./${named.huge}) · [Broken](./gone.mp4)\n\n![Inline](./preview.jpg)`;
  const page = `
    import React, { useSyncExternalStore } from 'react';
    import { createRoot } from 'react-dom/client';
    import { AgentReplica, HttpWebSocketTransport, RemoteSessionClient, HttpPreviewClient } from '@orchardworks/agent-client';
    import { MarkdownContent, PreviewWorkspace, PreviewProvider } from '@orchardworks/agent-client-web/react';
    const replica = new AgentReplica();
    const client = new RemoteSessionClient(${JSON.stringify(fixture.agentId)}, new HttpWebSocketTransport(${JSON.stringify(fixture.url + fixture.alice.basePath)}), replica);
    const resolveResource = (locator, source) => client.resolveResource(locator, source);
    const requestResource = async binding => (await client.requestResource(binding.resourceId)).payload.state;
    // Every part the page reads from the Host, for the test.
    window.rangeReads = [];
    const readRange = async (locator, source, offset, length) => {
      const state = await client.readResourceRange(locator, source, offset, length);
      window.rangeReads.push({ locator, offset, bytes: state.status === 'available' ? atob(state.contentBase64).length : 0 });
      return state;
    };
    const previewClient = new HttpPreviewClient(${JSON.stringify(fixture.url + fixture.alice.basePath)});
    function View() {
      const state = useSyncExternalStore(callback => replica.subscribe(callback), () => replica.getState());
      const context = { scopeKey: state.agent.id, bindings: [], resources: state.resources, resolveResource, requestResource, readRange };
      return <PreviewProvider client={previewClient} hostId="host" canManage={false} enabled={false}>
        <PreviewWorkspace className="test-stage" resourceScope="session"><div className="test-chat"><textarea aria-label="Conversation input" /><MarkdownContent markdown={${JSON.stringify(markdown)}} resourceContext={context} /></div></PreviewWorkspace>
      </PreviewProvider>;
    }
    const root = createRoot(document.getElementById('root'));
    client.subscribeStatus(status => { if (status === 'ready') root.render(<View />); });
    client.start();
    ${streaming ? "if (!navigator.serviceWorker.controller) navigator.serviceWorker.register('/sw.js', { scope: '/' });" : ''}
  `;
  const bundle = async (options: Parameters<typeof build>[0]) => (await build({ ...options, bundle: true, write: false, format: 'iife', platform: 'browser',
    define: { 'process.env.NODE_ENV': '"production"', ...options.define } })).outputFiles![0]!.text;
  scripts['/media-test.js'] = (await bundleFixturePage(page)).script;
  // The app's worker as the build makes it (app-shell-plugin.ts), with a shell of the page alone.
  scripts['/sw.js'] = await bundle({ entryPoints: [fileURLToPath(new URL('../src/app-shell/service-worker.ts', import.meta.url))],
    define: { __APP_SHELL__: JSON.stringify({ version: 'media-links-test', files: [] }) } });
  const browser = await engine.launch({ headless: true });
  onPreviewCleanup(() => browser.close());
  const phone = width <= 760;
  const context = await browser.newContext({ viewport: { width, height: 800 }, hasTouch: phone, isMobile: phone, serviceWorkers: streaming ? 'allow' : 'block' });
  const tab = await context.newPage();
  tab.setDefaultTimeout(10_000);
  const separator = fixture.alice.cookie.indexOf('=');
  await context.addCookies([{ name: fixture.alice.cookie.slice(0, separator), value: fixture.alice.cookie.slice(separator + 1), url: fixture.url, httpOnly: true, sameSite: 'Strict' }]);
  const errors: string[] = [];
  tab.on('pageerror', error => { if (error.message !== 'ResizeObserver loop completed with undelivered notifications.') errors.push(error.message); });
  tab.on('console', message => { if (message.type() === 'error' && /Content Security Policy|Refused/i.test(message.text())) errors.push(message.text()); });
  await tab.goto(fixture.url + '/media-test');
  if (streaming) {
    // The worker installs on the first visit and takes the page from the next start, as in the app.
    await tab.evaluate(async () => { await navigator.serviceWorker.ready; });
    await tab.reload();
    expect(await tab.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
  }
  await expect.poll(() => tab.getByRole('button', { name: '▶ Film', exact: true }).count()).toBe(1);
  return { page: tab, errors, phone, workspace };
}

function helpers(page: Page, phone: boolean) {
  const address = page.url();
  const panel = page.getByRole('dialog', { name: 'File preview' });
  return {
    panel,
    tap: async (name: string) => { const target = page.getByRole('button', { name, exact: true }); if (phone) await target.tap(); else await target.click(); },
    close: async () => { await panel.getByRole('button', { name: 'Close file preview' }).click(); await expect.poll(() => panel.count()).toBe(0); },
    usable: async () => {
      expect(page.url()).toBe(address);
      expect(await page.locator('dialog[open]').count()).toBe(0);
      const input = page.getByRole('textbox', { name: 'Conversation input' });
      await input.fill('');
      await input.click();
      await page.keyboard.type('ok');
      expect(await input.inputValue()).toBe('ok');
    },
    reads: (locator: RegExp) => page.evaluate(source => (window as unknown as { rangeReads: { locator: string; bytes: number }[] }).rangeReads
      .filter(read => new RegExp(source).test(read.locator)).reduce((sum, read) => sum + read.bytes, 0), locator.source),
    plays: async (element: 'video' | 'audio', label: string, seconds: number) => {
      const player = panel.locator(element);
      await expect.poll(() => player.getAttribute('aria-label')).toBe(label);
      await expect.poll(() => player.evaluate(media => (media as HTMLMediaElement).readyState), { timeout: 15_000 }).toBeGreaterThanOrEqual(1);
      expect(await player.evaluate(media => Math.round((media as HTMLMediaElement).duration))).toBe(seconds);
      await player.evaluate(media => { (media as HTMLMediaElement).muted = true; return (media as HTMLMediaElement).play(); });
      await expect.poll(() => player.evaluate(media => (media as HTMLMediaElement).currentTime)).toBeGreaterThan(0);
    },
  };
}

for (const engine of [webkit, chromium]) for (const width of [390, 1280]) {
  it(`streams a 100 MB film through the service worker and plays the rest, in ${engine.name()} at ${width}px`, async () => {
    const { page, errors, phone, workspace } = await open(engine, width, true);
    const { panel, tap, close, usable, reads, plays } = helpers(page, phone);

    const started = Date.now();
    await tap('▶ Film');
    const named = names(engine);
    await plays('video', `Video: ${named.film}`, 2);
    // It started within a few seconds, from its first parts: far less than the film crossed.
    expect(Date.now() - started).toBeLessThan(8_000);
    expect(await panel.locator('video').getAttribute('src')).toMatch(new RegExp(`^/__media-stream/[0-9a-f-]{36}/${named.film.replace('.', '\\.')}$`));
    expect(await reads(new RegExp(`${named.film}$`))).toBeLessThan(16 * MiB);
    // A seek lands where it was asked and shows a frame from there.
    const video = panel.locator('video');
    await video.evaluate(media => new Promise<void>(resolve => {
      // Paused, so the position read after the seek is the seek's, not where playback has run on to.
      (media as HTMLMediaElement).pause();
      media.addEventListener('seeked', () => resolve(), { once: true });
      (media as HTMLMediaElement).currentTime = 1.5;
    }));
    expect(await video.evaluate(media => [(media as HTMLMediaElement).seeking, Math.round((media as HTMLMediaElement).currentTime * 10) / 10])).toEqual([false, 1.5]);
    // The seek read only the parts around where it landed, not the rest of the film.
    expect(await reads(new RegExp(`${named.film}$`))).toBeLessThan(16 * MiB);
    await expect.poll(() => video.evaluate(media => (media as HTMLMediaElement).readyState)).toBeGreaterThanOrEqual(2);
    // The bytes a player gets for any range of the stream are the file's own, at its start, inside it, past a part's end and at its end.
    const file = await readFile(join(workspace, named.film));
    const src = (await video.getAttribute('src'))!;
    for (const [start, end] of [[0, 1023], [5000, 9000], [50 * MiB - 10, 50 * MiB + 2 * MiB + 10], [100 * MiB - 700, 100 * MiB - 1]] as const) {
      const answer = await page.evaluate(async ({ src, start, end }) => {
        const response = await fetch(src, { headers: { range: `bytes=${start}-${end}` } });
        return { status: response.status, range: response.headers.get('content-range'), bytes: Array.from(new Uint8Array(await response.arrayBuffer())) };
      }, { src, start, end });
      const served = Math.min(end - start + 1, 2 * MiB);
      expect([answer.status, answer.range]).toEqual([206, `bytes ${start}-${start + served - 1}/${100 * MiB}`]);
      expect(Buffer.from(answer.bytes).equals(file.subarray(start, start + served))).toBe(true);
    }
    await close();
    await usable();

    for (const [name, element, label, seconds] of [['Clip', 'video', `Video: ${named.clip}`, 2], ['Tone', 'audio', `Audio: ${named.tone}`, 1]] as const) {
      await tap(name);
      await plays(element, label, seconds);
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

    // Over 512 MiB the viewer says so at once, reads none of it and still closes.
    await tap('Huge');
    await expect.poll(() => panel.getByRole('alert').textContent(), { timeout: 3_000 }).toContain('over 512 MiB');
    expect(await reads(new RegExp(`${named.huge}$`))).toBe(0);
    expect(await panel.locator('video').count()).toBe(0);
    await close();
    await usable();

    await tap('Broken');
    await expect.poll(() => panel.getByRole('alert').textContent()).toContain('This file is not on the computer. It may have been moved or deleted, or not written yet.');
    await panel.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect.poll(() => panel.getByRole('alert').textContent()).toContain('This file is not on the computer. It may have been moved or deleted, or not written yet.');
    await close();
    await usable();
    expect(errors).toEqual([]);
  }, 60_000);
}

for (const engine of [webkit, chromium]) {
  it(`downloads a video with its progress where no service worker streams, then plays it, in ${engine.name()}`, async () => {
    const { page, errors, phone } = await open(engine, 390, false);
    const { panel, tap, close, usable, reads, plays } = helpers(page, phone);
    await tap('Short');
    await expect.poll(async () => (await panel.getByRole('status').allTextContents()).join(' ')).toMatch(/Downloading \d+%/);
    const named = names(engine);
    await plays('video', `Video: ${named.short}`, 2);
    expect(await panel.locator('video').getAttribute('src')).toMatch(/^blob:/);
    expect(await reads(new RegExp(`${named.short}$`))).toBeGreaterThanOrEqual(12 * MiB);
    await close();
    await usable();
    // Over 64 MiB nothing is downloaded whole: the viewer says why and offers the ways that work.
    await tap('Long');
    await expect.poll(() => panel.getByRole('alert').textContent(), { timeout: 3_000 }).toContain('over 64 MiB');
    expect(await reads(new RegExp(`${named.long}$`))).toBeLessThanOrEqual(64 * 1024);
    await close();
    await usable();
    expect(errors).toEqual([]);
  }, 60_000);
}
