# Links and media in a message
Module: the renderer's link handling, `agent-client-web/src/react/MarkdownContent.tsx` and `markdown-resources.tsx` (which link is a file on the Host), the viewer `agent-client-web/src/react/FilePreview.tsx` with `FilePreviewScope.tsx` (where a preview shows), Bot mode's preview outlet in `agent-remote-lab/src/features/chats/BotWorkspace.tsx`; the Host's reader `agent-session-runtime/src/resources/local-file-reader.ts` with `media-type.ts`.

| Clauses | Gaps when written | Closed by a test | Not tested, with the reason |
|---:|---:|---:|---:|
| 7 | 4 | 7 | 0 |

## Purpose
- L1. A tap inside a message never takes the app's own window away and never leaves the page without a way back: an installed app has no back button. Found 2026-12-14 (item 106): on the iPhone app, in a bot's chat, tapping the bot's "watch the film" or "see a frame" link opened the file viewer inside Window mode's workspace, which Bot mode hides; the viewer was a modal nobody could see, so every later tap was dead. (Tests: `media-links.spec.ts` in Bot and Window mode, which fails without the fix.)

## Rules
- L2. What the agent wrote is read the same for every provider, in the renderer: a link to a path or `file:` URL is a file on the Host and opens in the in-app viewer; an image (`![]()`) is read from the Host and shown inline, and tapped opens the image viewer; a link to `#…` stays on the page; any other web link (`http:`, `https:`, `mailto:`) opens outside the app (`target="_blank"`, `rel="noopener noreferrer"`); any other scheme is not a link. (Tests: `MarkdownContent.test.tsx` > "opens local file links through resource RPC without navigating the site", `media-links.spec.ts`.)
- L3. A file preview shows in the surface that holds the conversation that opened it: Window mode's workspace for its sessions, Bot mode's own outlet for a bot's chat. Changing the bot shown closes the preview its chat opened. On a phone the viewer covers the screen with its close control below the status bar; on a desktop it lies beside or over the conversation, above the panels' heads and the composer. (Tests: `media-links.spec.ts`, whose close control must be the topmost element where it is.)
- L4. Video and audio play in the viewer from the bytes the Host sent, through a local object URL (`<video controls playsinline>`, `<audio controls>`), labelled "Video: name" or "Audio: name". A picture opens the image viewer. (Tests: `FilePreview.test.tsx` > "plays video and audio the Host sent in the viewer", `media-links.spec.ts`, `media-links.browser.ts`.)
- L5. A file that cannot load says why where its content would be, with Retry, which reads it again; media the device cannot decode says "This media cannot be played on this device." with Retry. The viewer always closes, and the page is usable after. (Tests: `FilePreview.test.tsx`, `media-links.spec.ts`, `media-links.browser.ts`.)

## Limits
- L6. The Host's reader serves audio and video it recognises by their bytes (MP4 and QuickTime by the `ftyp` box, M4A, WebM, Ogg, FLAC, WAV, MP3), within the same 4 MiB a file of any kind may have on this path; the name never decides the type. A larger file is refused with "Local resource exceeds the configured byte limit." in the viewer (L5). (Tests: `local-file-reader.test.ts` > "reads audio and video the agent produced, by their bytes rather than their names".)
- L7. Media is read and played on the signed-in page through the session's own channel, so it needs no other authorization and no address the phone cannot reach. (Tests: `media-links.browser.ts`, over a real Relay and Host reader, in WebKit and Chromium at 390 and 1280 px.)
