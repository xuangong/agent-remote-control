import { mkdtemp, mkdir, realpath, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

import { afterEach, describe, expect, test } from 'vitest';

import { createLocalFileResourceReader } from './local-file-reader.js';

const PNG = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
const roots: string[] = [];

afterEach(async () => {
  const { rm } = await import('node:fs/promises');
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('local file resource reader', () => {
  test('reads a permitted raster image and resolves relative to its source document', async () => {
    const root = await workspace();
    const document = join(root, 'docs', 'report.md');
    const image = join(root, 'docs', 'images', 'result.png');
    await mkdir(dirname(image), { recursive: true });
    await writeFile(document, '# Report');
    await writeFile(image, PNG);
    const reader = await createLocalFileResourceReader({ roots: [root] });

    await expect(reader.read('./images/result.png', document)).resolves.toEqual({
      status: 'available',
      mediaType: 'image/png',
      bytes: PNG,
    });
    await expect(reader.read(image)).resolves.toMatchObject({ status: 'available', mediaType: 'image/png' });
    await expect(reader.read(`file://${image}`)).resolves.toMatchObject({ status: 'available', mediaType: 'image/png' });
    await writeFile(join(root, 'docs', 'my image.png'), PNG);
    await expect(reader.read('./my%20image.png', document)).resolves.toMatchObject({ status: 'available', mediaType: 'image/png' });
  });

  test('says plainly, with a code, that a file inside the conversation is not there, on whole and ranged reads', async () => {
    const root = await realpath(await workspace());
    const reader = await createLocalFileResourceReader({ roots: [root] });
    const missing = { status: 'unavailable', reason: 'This file is not on this computer: it may have been moved or deleted, or not written yet.', code: 'missing' };
    await expect(reader.read(join(root, 'neck', 'index.html'))).resolves.toEqual(missing);
    await expect(reader.readRange(join(root, 'gone.mp4'), undefined, 0, 10)).resolves.toEqual(missing);
  });

  test('reads code, Markdown and HTML as source through the same authorized reader', async () => {
    const root = await workspace();
    const reader = await createLocalFileResourceReader({ roots: [root] });
    for (const [name, text, mediaType] of [
      ['source.ts', 'export const greeting = "你好";', 'text/plain'],
      ['report.md', '# Report\n\n![Result](./result.png)', 'text/plain'],
      ['page.html', '<!doctype html><script>alert(1)</script>', 'text/html'],
      ['config.json', '{"enabled": true}', 'application/json'],
      ['icon.svg', '<svg><script>alert(1)</script></svg>', 'image/svg+xml'],
    ]) {
      await writeFile(join(root, name!), text!);
      await expect(reader.read(name!)).resolves.toEqual({ status: 'available', mediaType, bytes: new TextEncoder().encode(text) });
    }
  });

  test('bounds text previews and rejects binary bytes disguised as source', async () => {
    const root = await workspace();
    const reader = await createLocalFileResourceReader({ roots: [root] });
    await writeFile(join(root, 'binary.ts'), Uint8Array.from([97, 0, 98]));
    await writeFile(join(root, 'large.ts'), 'a'.repeat(1024 * 1024 + 1));
    await expect(reader.read('binary.ts')).resolves.toMatchObject({ status: 'unavailable' });
    await expect(reader.read('large.ts')).resolves.toMatchObject({ status: 'unavailable' });
  });

  test('denies paths outside the authorized roots including traversal and symlink escapes', async () => {
    const root = await workspace();
    const outsideRoot = await workspace();
    const outside = join(outsideRoot, 'secret.png');
    await writeFile(outside, PNG);
    await symlink(outside, join(root, 'linked.png'));
    const reader = await createLocalFileResourceReader({ roots: [root] });

    await expect(reader.read(outside)).resolves.toMatchObject({ status: 'unavailable' });
    await expect(reader.read(`../${basename(outsideRoot)}/secret.png`)).resolves.toMatchObject({ status: 'unavailable' });
    await expect(reader.read('linked.png')).resolves.toMatchObject({ status: 'unavailable' });
  });

  test('denies ranged reads outside the authorized roots by the same rules: traversal, absolute paths, file URLs and symlinks out', async () => {
    const root = await workspace();
    const outsideRoot = await workspace();
    const video = Uint8Array.from([0, 0, 0, 24, ...Buffer.from('ftypisom'), 1, 2, 3, 4]);
    const outside = join(outsideRoot, 'secret.mp4');
    await writeFile(outside, video);
    await writeFile(join(root, 'inside.mp4'), video);
    await symlink(outside, join(root, 'linked.mp4'));
    await mkdir(join(root, 'docs'));
    await symlink(outsideRoot, join(root, 'docs', 'escape'));
    const reader = await createLocalFileResourceReader({ roots: [root] });
    const escapes = [outside, `file://${outside}`, `../${basename(outsideRoot)}/secret.mp4`, 'docs/../../' + `${basename(outsideRoot)}/secret.mp4`,
      encodeURI(`../${basename(outsideRoot)}/secret.mp4`).replace('..', '%2E%2E'), 'linked.mp4', 'docs/escape/secret.mp4'];
    for (const locator of escapes) {
      const answer = await reader.readRange(locator, undefined, 0, 16);
      expect(answer.status, locator).toBe('unavailable');
      expect(answer).not.toHaveProperty('contentBase64');
    }
    // Relative to a source document outside the roots, or with a source that is not a path, nothing is read either.
    await expect(reader.readRange('secret.mp4', join(outsideRoot, 'notes.md'), 0, 16)).resolves.toMatchObject({ status: 'unavailable' });
    await expect(reader.readRange('inside.mp4', 'https://example.com/notes.md', 0, 16)).resolves.toMatchObject({ status: 'unavailable' });
    await expect(reader.readRange('inside.mp4', join(root, 'notes.md'), 0, 16)).resolves.toMatchObject({ status: 'available' });
    // The old path refuses the same locators.
    for (const locator of escapes) await expect(reader.read(locator)).resolves.toMatchObject({ status: 'unavailable' });
  });

  test('reads files in the conversation\'s other folders, read again for each request, and still refuses traversal and symlinks out of all of them', async () => {
    const own = await workspace();
    const worktree = await workspace();
    const outsideRoot = await workspace();
    const video = Uint8Array.from([0, 0, 0, 24, ...Buffer.from('ftypisom'), 1, 2, 3, 4]);
    await mkdir(join(worktree, 'outputs'));
    await writeFile(join(worktree, 'outputs', 'reference.jpg'), Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 16]));
    await writeFile(join(worktree, 'outputs', 'clip.mp4'), video);
    await writeFile(join(outsideRoot, 'secret.png'), PNG);
    await symlink(join(outsideRoot, 'secret.png'), join(worktree, 'linked.png'));
    let conversation: string[] = [];
    const reader = await createLocalFileResourceReader({ roots: [own], conversationRoots: async () => conversation });
    const image = join(worktree, 'outputs', 'reference.jpg');

    // Before the sub-session's worktree belongs to the conversation, its file is refused and the refusal names the folders that apply.
    const refused = await reader.read(image);
    expect(refused).toMatchObject({ status: 'unavailable', code: 'outside_conversation' });
    await expect(reader.readRange(join(worktree, 'outputs', 'clip.mp4'), undefined, 0, 16)).resolves.toMatchObject({ status: 'unavailable', code: 'outside_conversation' });
    // The folder the owner may allow is the one that holds the file, with symlinks resolved; a missing file or a folder has none.
    await expect(reader.allowableFolder(`file://${image}`, undefined)).resolves.toEqual({ folder: await realpath(join(worktree, 'outputs')) });
    await expect(reader.allowableFolder(join(worktree, 'missing.jpg'), undefined)).resolves.toHaveProperty('refusal');
    await expect(reader.allowableFolder(worktree, undefined)).resolves.toHaveProperty('refusal');
    expect((refused as { reason: string }).reason).toContain(own);
    expect((refused as { reason: string }).reason).not.toContain(worktree);

    conversation = [worktree, join(outsideRoot, 'gone')];
    await expect(reader.read(image)).resolves.toMatchObject({ status: 'available', mediaType: 'image/jpeg' });
    await expect(reader.read(`file://${image}`)).resolves.toMatchObject({ status: 'available' });
    await expect(reader.readRange(join(worktree, 'outputs', 'clip.mp4'), undefined, 0, 16)).resolves.toMatchObject({ status: 'available', mediaType: 'video/mp4' });
    const escapes = [join(outsideRoot, 'secret.png'), `${worktree}/../${basename(outsideRoot)}/secret.png`, join(worktree, 'linked.png'), `../${basename(outsideRoot)}/secret.png`];
    for (const locator of escapes) {
      const answer = await reader.read(locator);
      expect(answer.status, locator).toBe('unavailable');
      expect((answer as { reason: string }).reason, locator).not.toContain('gone');
    }
    // A failing list of the conversation's folders leaves the session's own.
    const failing = await createLocalFileResourceReader({ roots: [own], conversationRoots: async () => { throw new Error('unreadable'); } });
    await expect(failing.read(image)).resolves.toMatchObject({ status: 'unavailable' });
  });

  test('denies unsupported, empty, non-regular, and oversized files before returning bytes', async () => {
    const root = await workspace();
    await writeFile(join(root, 'binary.bin'), Uint8Array.from([0, 1, 2, 255]));
    await writeFile(join(root, 'empty.png'), '');
    await writeFile(join(root, 'large.png'), Uint8Array.from([...PNG, ...new Uint8Array(32)]));
    await mkdir(join(root, 'directory.png'));
    const reader = await createLocalFileResourceReader({ roots: [root], maxBytes: 16 });

    await expect(reader.read('binary.bin')).resolves.toMatchObject({ status: 'unavailable' });
    await expect(reader.read('empty.png')).resolves.toMatchObject({ status: 'unavailable' });
    await expect(reader.read('large.png')).resolves.toMatchObject({ status: 'unavailable' });
    await expect(reader.read('directory.png')).resolves.toMatchObject({ status: 'unavailable' });
  });

  test('reads audio and video the agent produced, by their bytes rather than their names', async () => {
    const root = await workspace();
    const box = (brand: string) => Uint8Array.from([0, 0, 0, 24, ...Buffer.from(`ftyp${brand}`), 0, 0, 0, 0, ...Buffer.from('isom')]);
    await writeFile(join(root, 'clip.mp4'), box('isom'));
    await writeFile(join(root, 'clip.mov'), box('qt  '));
    await writeFile(join(root, 'voice.m4a'), box('M4A '));
    await writeFile(join(root, 'clip.webm'), Uint8Array.from([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3]));
    await writeFile(join(root, 'song.mp3'), Uint8Array.from([...Buffer.from('ID3'), 4, 0, 0, 0, 0]));
    await writeFile(join(root, 'tone.wav'), Uint8Array.from([...Buffer.from('RIFF'), 0, 0, 0, 0, ...Buffer.from('WAVE')]));
    await writeFile(join(root, 'named-video.mp4'), 'plain text, not a video');
    const reader = await createLocalFileResourceReader({ roots: [root] });

    const types = await Promise.all(['clip.mp4', 'clip.mov', 'voice.m4a', 'clip.webm', 'song.mp3', 'tone.wav']
      .map(async name => (await reader.read(name) as { mediaType?: string }).mediaType));
    expect(types).toEqual(['video/mp4', 'video/quicktime', 'audio/mp4', 'video/webm', 'audio/mpeg', 'audio/wav']);
    await expect(reader.read('named-video.mp4')).resolves.toMatchObject({ status: 'available', mediaType: 'text/plain' });
  });

  test('reads parts of an audio or video file of up to 512 MiB, and nothing else', async () => {
    const root = await workspace();
    const outside = await workspace();
    const video = Uint8Array.from({ length: 1000 }, (_, index) => index % 251);
    video.set([0, 0, 0, 24, ...Buffer.from('ftypisom')]);
    await writeFile(join(root, 'clip.mp4'), video);
    await writeFile(join(root, 'notes.txt'), 'not media');
    await writeFile(join(outside, 'clip.mp4'), video);
    const { truncate } = await import('node:fs/promises');
    await writeFile(join(root, 'huge.mp4'), video);
    await truncate(join(root, 'huge.mp4'), 512 * 1024 * 1024 + 1);
    await writeFile(join(root, 'largest.mp4'), video);
    await truncate(join(root, 'largest.mp4'), 512 * 1024 * 1024);
    const reader = await createLocalFileResourceReader({ roots: [root] });

    const part = await reader.readRange('clip.mp4', undefined, 100, 50);
    expect(part).toMatchObject({ status: 'available', mediaType: 'video/mp4', byteLength: 1000, offset: 100 });
    expect([...Buffer.from((part as { contentBase64: string }).contentBase64, 'base64')]).toEqual([...video.slice(100, 150)]);
    const tail = await reader.readRange('clip.mp4', undefined, 990, 4 * 1024 * 1024);
    expect(Buffer.from((tail as { contentBase64: string }).contentBase64, 'base64').byteLength).toBe(10);
    expect((tail as { version: string }).version).toBe((part as { version: string }).version);
    await expect(reader.readRange('clip.mp4', undefined, 1000, 10)).resolves.toMatchObject({ status: 'available', contentBase64: '' });
    await expect(reader.readRange('largest.mp4', undefined, 512 * 1024 * 1024 - 4, 4)).resolves.toMatchObject({ status: 'available', byteLength: 512 * 1024 * 1024 });
    await expect(reader.readRange('huge.mp4', undefined, 0, 10)).resolves.toMatchObject({ status: 'unavailable', reason: 'Local media exceeds the 512 MiB limit.', code: 'too_large' });
    await expect(reader.readRange('notes.txt', undefined, 0, 10)).resolves.toMatchObject({ status: 'unavailable', reason: 'Local resource is not audio or video.', code: 'not_media' });
    await expect(reader.readRange(join(outside, 'clip.mp4'), undefined, 0, 10)).resolves.toMatchObject({ status: 'unavailable', reason: expect.stringContaining('outside the folders of this conversation') });
    await expect(reader.readRange('clip.mp4', undefined, 0, 4 * 1024 * 1024 + 1)).resolves.toMatchObject({ status: 'unavailable' });
    await writeFile(join(root, 'clip.mp4'), video.slice(0, 900));
    expect((await reader.readRange('clip.mp4', undefined, 0, 10) as { version: string }).version).not.toBe((part as { version: string }).version);
  });

  test('keeps the default raster payload within the single-frame transport budget', async () => {
    const root = await workspace();
    const bytes = new Uint8Array(4 * 1024 * 1024 + 1);
    bytes.set(PNG);
    await writeFile(join(root, 'transport-oversized.png'), bytes);
    const reader = await createLocalFileResourceReader({ roots: [root] });

    await expect(reader.read('transport-oversized.png')).resolves.toMatchObject({ status: 'unavailable' });
  });
});

async function workspace(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'agent-remote-resource-'));
  roots.push(root);
  return root;
}
