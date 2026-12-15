import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, webkit } from '@playwright/test';
import { bundleFixturePage } from './fixture-bundle.js';
import { expect, it } from 'vitest';
import { controllerContentSecurityPolicy, FILE_FRAME_PATH, fileFrameDocument, fileFrameHeaders } from '@orchardworks/agent-relay-core';
import { onPreviewCleanup, previewFixture } from '@orchardworks/agent-relay-node/testing/preview-tunnel-fixture';

for (const engine of [chromium, webkit]) for (const width of [390, 1280]) {
  it(`reads local files and images in a read-only sidebar in ${engine.name()} at ${width}px`, async () => {
    const workspace = await realpath(await mkdtemp(join(tmpdir(), 'arc-file-preview-')));
    onPreviewCleanup(() => rm(workspace, { recursive: true, force: true }));
    const codePath = join(workspace, 'main.ts');
    await writeFile(codePath, 'export const greeting = "你好";\n// Read only');
    await mkdir(join(workspace, 'docs'));
    await mkdir(join(workspace, 'appendix'));
    await writeFile(join(workspace, 'docs/report.md'), [
      '# Report', '**Summary**', '- First finding\n- Second finding',
      '| One | Two | Three | Four | Five | Six |\n| --- | --- | --- | --- | --- | --- |\n| Ready | Ready | Ready | Ready | Ready | Ready |',
      '```text\n' + 'Long code sample '.repeat(30) + '\n```',
      '![Report diagram](./report.png)', '[Notes](../appendix/notes.md)',
      'This is a long paragraph for reading on a mobile screen. '.repeat(20),
      '<script>window.fileExecuted = true</script>',
    ].join('\n\n'));
    await writeFile(join(workspace, 'appendix/notes.md'), '# Notes\n\n![Nested diagram](./nested.png)\n\n[Report](../docs/report.md)');
    await mkdir(join(workspace, 'site'));
    await writeFile(join(workspace, 'site/page.css'), 'h1 { color: rgb(12, 34, 56); }');
    await writeFile(join(workspace, 'site/page.js'), 'document.querySelector("h1").textContent = "Rendered page";');
    await writeFile(join(workspace, 'page.html'), '<!doctype html><link rel="stylesheet" href="./site/page.css"><script src="./site/page.js" defer></script>'
      + '<h1>Static heading</h1><ul id="items"></ul><img src="./wide.png" alt="Page image">'
      + '<a href="https://example.com/">External</a> <a href="./main.ts">Local</a>'
      + '<form id="handled"><button>Handled submit</button></form><form id="plain"><button>Plain submit</button></form>'
      + '<button id="greet" type="button">Greet</button>'
      + '<script>const body = document.body; body.dataset.executed = "yes";'
      + 'for (const name of ["One", "Two", "Three"]) document.getElementById("items").append(Object.assign(document.createElement("li"), { textContent: name }));'
      + 'try { parent.document; body.dataset.parent = "readable" } catch { body.dataset.parent = "isolated" }'
      + 'try { document.cookie; body.dataset.cookie = "readable" } catch { body.dataset.cookie = "isolated" }'
      + 'try { localStorage.length; body.dataset.storage = "readable" } catch { body.dataset.storage = "isolated" }'
      + 'fetch("/").then(() => { body.dataset.fetch = "allowed" }, () => { body.dataset.fetch = "blocked" });'
      + 'document.getElementById("handled").addEventListener("submit", event => { event.preventDefault(); body.dataset.submitted = "handled"; });'
      + 'document.getElementById("plain").addEventListener("submit", () => { body.dataset.plain = "submitted"; });'
      + 'document.getElementById("greet").addEventListener("click", () => { body.dataset.greeted = String(confirm("Greetings from the file")); });'
      + 'try { window.parent.fileExecuted = true } catch {}</script>');
    const png = await readFile(new URL('./fixtures/markdown-wide.png', import.meta.url));
    await writeFile(join(workspace, 'wide.png'), png);
    await writeFile(join(workspace, 'docs/report.png'), png);
    await writeFile(join(workspace, 'appendix/nested.png'), png);
    const css = await readFile(new URL('../../agent-client-web/src/styles.css', import.meta.url), 'utf8');
    let browserScript = '';
    let heldStylesheet: (() => void) | undefined;
    const fixture = await previewFixture({ workspace, servePage: async (request, response) => {
      // A stylesheet still on its way, as a lazily loaded surface's is while the page is idle: answered only when the test lets it go.
      if (request.url === '/loading-surface.css') { heldStylesheet = () => { response.setHeader('content-type', 'text/css'); response.end(''); }; return true; }
      if (request.url === FILE_FRAME_PATH) { response.writeHead(200, fileFrameHeaders); response.end(fileFrameDocument); return true; }
      if (request.url === '/file-test.js') { response.setHeader('content-type', 'application/javascript; charset=utf-8'); response.end(browserScript); return true; }
      if (request.url === '/file-test') {
        response.setHeader('content-type', 'text/html');
        // The website's policy, which the rendered HTML frame inherits.
        response.setHeader('content-security-policy', controllerContentSecurityPolicy(fixture.url));
        response.end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css} body { margin:0; --agent-preview-layer:146; } .test-stage { height:100dvh; } .test-chat { padding:16px; } .test-global { position:fixed; z-index:145; right:0; top:80px; width:min(440px,100vw); height:240px; background:white; }</style><div id="root"></div><script src="/file-test.js"></script>`);
        return true;
      }
      return false;
    } });
    const markdown = `[Code](${codePath}#L2) [Markdown](./docs/report.md) [Markdown line](./docs/report.md#L3) [HTML](file://${workspace}/page.html) [Missing](./missing.ts) [Denied](/etc/hosts)\n\n![Diagram](./wide.png)`;
    const source = `
      import React, { useSyncExternalStore, useState } from 'react';
      import { createRoot } from 'react-dom/client';
      import { AgentReplica, HttpWebSocketTransport, RemoteSessionClient } from '@orchardworks/agent-client';
      import { MarkdownContent, PreviewWorkspace, PreviewProvider, FilePreviewScope } from '@orchardworks/agent-client-web/react';
      import { HttpPreviewClient } from '@orchardworks/agent-client';
      const replica = new AgentReplica();
      const client = new RemoteSessionClient(${JSON.stringify(fixture.agentId)}, new HttpWebSocketTransport(${JSON.stringify(fixture.url + fixture.alice.basePath)}), replica);
      const resolveResource = (locator, source) => client.resolveResource(locator, source);
      const requestResource = async binding => (await client.requestResource(binding.resourceId)).payload.state;
      const previewClient = new HttpPreviewClient(${JSON.stringify(fixture.url + fixture.alice.basePath)});
      function View() {
        const state = useSyncExternalStore(callback => replica.subscribe(callback), () => replica.getState());
        const [scope, setScope] = useState('session');
        const [globalScope, setGlobalScope] = useState('ask-a');
        const [globalVisible, setGlobalVisible] = useState(false);
        window.switchScope = () => setScope(value => value === 'session' ? 'other' : 'session');
        window.showGlobal = () => setGlobalVisible(true);
        window.replaceGlobal = () => setGlobalScope('ask-b');
        window.hideGlobal = () => setGlobalVisible(false);
        const context = { scopeKey: state.agent.id, bindings: [], resources: state.resources, resolveResource, requestResource };
        return <PreviewProvider client={previewClient} hostId="host" canManage={false} enabled={false}>
          {globalVisible ? <FilePreviewScope resourceScope={globalScope}><aside className="test-global"><MarkdownContent markdown="[Ask report](./docs/report.md)" resourceContext={context} /></aside></FilePreviewScope> : null}
          <PreviewWorkspace className="test-stage" resourceScope={scope}><div className="test-chat"><textarea aria-label="Conversation input" /><MarkdownContent markdown={${JSON.stringify(markdown)}} resourceContext={context} /></div></PreviewWorkspace>
        </PreviewProvider>;
      }
      const root = createRoot(document.getElementById('root'));
      client.subscribeStatus(status => { if (status === 'ready') root.render(<View />); });
      client.start();
    `;
    const bundled = await bundleFixturePage(source);
    browserScript = bundled.script;
    const browser = await engine.launch({ headless: true });
    onPreviewCleanup(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height: 800 }, hasTouch: width <= 760, isMobile: width <= 760 });
    page.setDefaultTimeout(10_000);
    const separator = fixture.alice.cookie.indexOf('=');
    await page.context().addCookies([{ name: fixture.alice.cookie.slice(0, separator), value: fixture.alice.cookie.slice(separator + 1), url: fixture.url, httpOnly: true, sameSite: 'Strict' }]);
    const errors: string[] = [];
    const fileRequests: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => { if (request.url().includes('/etc/hosts') || request.url().includes(workspace)) fileRequests.push(request.url()); });
    await page.goto(fixture.url + '/file-test');
    await page.waitForLoadState('networkidle');
    expect(errors).toEqual([]);
    const panel = page.getByRole('dialog', { name: 'File preview' });
    await page.getByRole('button', { name: 'Code', exact: true }).click();
    await expect.poll(() => panel.locator('.cm-content').textContent()).toContain('export const greeting');
    expect(await panel.locator('.cm-content').getAttribute('contenteditable')).toBe('false');
    await panel.locator('.cm-content').focus();
    await page.keyboard.type('unexpected edit');
    expect(await panel.locator('.cm-content').textContent()).not.toContain('unexpected edit');
    const box = await panel.boundingBox();
    expect(box!.width).toBeCloseTo(width <= 760 ? width : width / 2, 0);
    if (width > 760) {
      await page.getByRole('textbox', { name: 'Conversation input' }).fill('Conversation remains interactive');
      const divider = page.getByRole('separator');
      await divider.focus(); await page.keyboard.press('ArrowLeft');
      expect((await panel.boundingBox())!.width).toBeGreaterThan(box!.width);
    }
    await page.screenshot({ path: join(tmpdir(), `arc-file-preview-${engine.name()}-${width}.png`) });
    await writeFile(codePath, 'export const refreshed = true;');
    await panel.getByRole('button', { name: 'Refresh file' }).click();
    await expect.poll(() => panel.locator('.cm-content').textContent()).toContain('refreshed');
    await panel.getByRole('button', { name: 'Close file preview' }).click();
    await page.getByRole('button', { name: 'Markdown', exact: true }).click();
    await expect.poll(() => panel.locator('h1').textContent()).toBe('Report');
    expect(await panel.locator('.agent-file-markdown strong').textContent()).toBe('Summary');
    expect(await panel.locator('.agent-file-markdown table').count()).toBe(1);
    expect(await panel.locator('.agent-file-markdown li').count()).toBe(2);
    expect(await panel.locator('.cm-content').count()).toBe(0);
    expect(await panel.getByRole('button', { name: 'Wrap lines' }).count()).toBe(0);
    await expect.poll(() => panel.getByRole('img', { name: 'Report diagram', exact: true }).evaluate(image => (image as HTMLImageElement).naturalWidth)).toBe(1200);
    await expect.poll(() => panel.getByRole('img', { name: 'Report diagram', exact: true }).evaluate(image => getComputedStyle(image).opacity)).toBe('1');
    expect(await panel.locator('.agent-file-body').evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    expect(await page.evaluate(() => (window as any).fileExecuted)).toBeUndefined();
    await page.screenshot({ path: join(tmpdir(), `arc-markdown-preview-${engine.name()}-${width}.png`) });
    await panel.getByRole('button', { name: 'Show Markdown source' }).click();
    await expect.poll(() => panel.locator('.cm-content').textContent()).toContain('**Summary**');
    const measureSource = () => panel.locator('.cm-content').evaluate(element => {
      const text = element.querySelector('.cm-line')!;
      const range = document.createRange(); range.selectNodeContents(text);
      return { font: getComputedStyle(text).fontSize, height: range.getBoundingClientRect().height,
        scale: window.visualViewport?.scale };
    });
    const wrapped = await measureSource();
    await panel.getByRole('button', { name: 'Wrap lines', exact: true }).click();
    await expect.poll(() => panel.locator('.cm-lineWrapping').count()).toBe(0);
    const unwrapped = await measureSource();
    expect(unwrapped.height).toBeCloseTo(wrapped.height, 1);
    expect(unwrapped.font).toBe(wrapped.font);
    expect(unwrapped.scale).toBe(wrapped.scale);
    await panel.getByRole('button', { name: 'Wrap lines', exact: true }).click();
    await expect.poll(() => panel.locator('.cm-lineWrapping').count()).toBe(1);
    expect((await measureSource()).height).toBeCloseTo(wrapped.height, 1);
    await panel.getByRole('button', { name: 'Show rendered Markdown' }).click();
    await panel.getByRole('button', { name: 'Notes', exact: true }).click();
    await expect.poll(() => panel.locator('h1').textContent()).toBe('Notes');
    await expect.poll(() => panel.getByRole('img', { name: 'Nested diagram', exact: true }).evaluate(image => (image as HTMLImageElement).naturalWidth)).toBe(1200);
    await expect.poll(() => panel.getByRole('img', { name: 'Nested diagram', exact: true }).evaluate(image => getComputedStyle(image).opacity)).toBe('1');
    await panel.getByRole('button', { name: 'Report', exact: true }).click();
    await expect.poll(() => panel.locator('h1').textContent()).toBe('Report');
    // The focus goes back to the link even while a stylesheet is still loading as the viewer closes: WebKit then judges focus from the
    // style computed while the modal viewer made the page inert.
    await page.evaluate(() => document.head.append(Object.assign(document.createElement('link'), { rel: 'stylesheet', href: '/loading-surface.css' })));
    await expect.poll(() => !!heldStylesheet).toBe(true);
    await panel.getByRole('button', { name: 'Close file preview' }).click();
    expect(await page.getByRole('button', { name: 'Markdown', exact: true }).evaluate(button => button === document.activeElement)).toBe(true);
    heldStylesheet!();
    await page.getByRole('button', { name: 'Markdown line', exact: true }).click();
    await expect.poll(() => panel.locator('.cm-content').textContent()).toContain('**Summary**');
    expect(await panel.locator('.cm-activeLineGutter').textContent()).toBe('3');
    await panel.getByRole('button', { name: 'Show rendered Markdown' }).click();
    await expect.poll(() => panel.locator('h1').textContent()).toBe('Report');
    await panel.getByRole('button', { name: 'Close file preview' }).click();
    await page.getByRole('button', { name: 'HTML', exact: true }).click();
    const rendered = panel.frameLocator('iframe[title="Rendered HTML: page.html"]');
    await expect.poll(() => rendered.locator('h1').textContent()).toBe('Rendered page');
    await expect.poll(() => rendered.locator('li').allTextContents()).toEqual(['One', 'Two', 'Three']);
    await expect.poll(() => rendered.locator('h1').evaluate(heading => getComputedStyle(heading).color)).toBe('rgb(12, 34, 56)');
    await expect.poll(() => rendered.getByRole('img', { name: 'Page image' }).evaluate(image => (image as HTMLImageElement).naturalWidth)).toBe(1200);
    // Only HTTPS requests are allowed; this fixture serves plain HTTP.
    await expect.poll(() => rendered.locator('body').getAttribute('data-fetch')).toBe('blocked');
    const dialogs: string[] = [];
    page.once('dialog', dialog => { dialogs.push(dialog.message()); void dialog.accept(); });
    await rendered.getByRole('button', { name: 'Greet' }).click();
    await expect.poll(() => rendered.locator('body').getAttribute('data-greeted')).toBe('true');
    expect(dialogs).toEqual(['Greetings from the file']);
    await rendered.getByRole('button', { name: 'Handled submit' }).click();
    await expect.poll(() => rendered.locator('body').getAttribute('data-submitted')).toBe('handled');
    // A submission the page does not handle runs its handler, then never leaves the file.
    await rendered.getByRole('button', { name: 'Plain submit' }).click();
    await expect.poll(() => rendered.locator('body').getAttribute('data-plain')).toBe('submitted');
    await page.waitForTimeout(300);
    expect(await rendered.locator('h1').textContent()).toBe('Rendered page');
    const body = rendered.locator('body');
    expect([await body.getAttribute('data-parent'), await body.getAttribute('data-cookie'), await body.getAttribute('data-storage')]).toEqual(['isolated', 'isolated', 'isolated']);
    expect(await rendered.getByText('External').getAttribute('target')).toBe('_blank');
    expect(await page.evaluate(() => (window as any).fileExecuted)).toBeUndefined();
    expect((await panel.locator('iframe').boundingBox())!.height).toBeGreaterThan(200);
    await page.screenshot({ path: join(tmpdir(), `arc-html-preview-${engine.name()}-${width}.png`) });
    await rendered.getByText('Local').click();
    await expect.poll(() => panel.locator('.agent-file-heading strong').textContent()).toBe('main.ts');
    await expect.poll(() => panel.locator('.cm-content').textContent()).toContain('export const refreshed');
    await panel.getByRole('button', { name: 'Close file preview' }).click();
    await page.getByRole('button', { name: 'HTML', exact: true }).click();
    await expect.poll(() => rendered.locator('h1').textContent()).toBe('Rendered page');
    await panel.getByRole('button', { name: 'Show HTML source' }).click();
    await expect.poll(() => panel.locator('.cm-content').textContent()).toContain('<script>');
    expect(await page.evaluate(() => (window as any).fileExecuted)).toBeUndefined();
    await panel.getByRole('button', { name: 'Close file preview' }).click();
    await page.getByRole('button', { name: 'Missing', exact: true }).click();
    await expect.poll(() => panel.getByRole('alert').textContent()).toContain('This file is not on the computer. It may have been moved or deleted, or not written yet.');
    await writeFile(join(workspace, 'missing.ts'), 'Recovered file');
    await panel.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect.poll(() => panel.locator('.cm-content').textContent()).toContain('Recovered file');
    await panel.getByRole('button', { name: 'Close file preview' }).click();
    await page.getByRole('button', { name: 'Denied', exact: true }).click();
    await expect.poll(() => panel.getByRole('alert').textContent()).toContain('outside the folders of this conversation');
    expect(await panel.locator('.cm-content').count()).toBe(0);
    // Reading it again would not change the refusal: no Retry, the owner's way to allow its folder instead.
    expect(await panel.getByRole('alert').getByRole('button', { name: 'Retry', exact: true }).count()).toBe(0);
    expect(await panel.getByRole('alert').getByRole('button', { name: 'Allow this folder', exact: true }).count()).toBe(1);
    await panel.getByRole('button', { name: 'Close file preview' }).click();
    await page.getByRole('button', { name: 'Open image: Diagram' }).click();
    const imagePanel = page.getByRole('dialog', { name: 'Image preview', exact: true });
    await expect.poll(() => imagePanel.locator('img').evaluate(image => (image as HTMLImageElement).naturalWidth)).toBe(1200);
    expect((await imagePanel.boundingBox())!.width).toBeGreaterThanOrEqual(width * 0.98);
    await page.evaluate(() => (window as any).switchScope());
    await expect.poll(() => imagePanel.count()).toBe(0);
    await page.evaluate(() => (window as any).showGlobal());
    await page.getByRole('button', { name: 'Ask report', exact: true }).click();
    await expect.poll(() => panel.locator('h1').textContent()).toBe('Report');
    await page.evaluate(() => (window as any).switchScope());
    expect(await panel.locator('h1').textContent()).toBe('Report');
    expect(await panel.evaluate(element => {
      const box = element.getBoundingClientRect();
      return element.contains(document.elementFromPoint(box.right - 30, box.top + 24));
    })).toBe(true);
    await panel.getByRole('button', { name: 'Notes', exact: true }).click();
    await expect.poll(() => panel.locator('h1').textContent()).toBe('Notes');
    await page.evaluate(() => (window as any).replaceGlobal());
    await expect.poll(() => panel.count()).toBe(0);
    await page.getByRole('button', { name: 'Ask report', exact: true }).click();
    await expect.poll(() => panel.locator('h1').textContent()).toBe('Report');
    await page.evaluate(() => (window as any).hideGlobal());
    await expect.poll(() => panel.count()).toBe(0);
    expect(fileRequests).toEqual([]);
    expect(errors).toEqual([]);
  }, 45_000);
}
