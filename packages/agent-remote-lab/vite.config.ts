import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { FILE_FRAME_PATH, fileFrameDocument, fileFrameHeaders } from '@orchardworks/agent-relay-core';
import { bundleBudget } from './bundle-budget.js';
import { appShellWorker } from './app-shell-plugin.js';
import { launchScreen } from './launch-screen-plugin.js';
import { startChunkStyles } from './start-chunk-styles-plugin.js';
import { retryableImportsPlugin } from './retryable-imports-plugin.js';

const relayTarget = process.env.VITE_AGENT_REMOTE_RELAY_TARGET ?? 'http://127.0.0.1:4910';
const root = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  root,
  // Measured after stage 6 (2026-11-14): entry 63.6 KB and App 544 KB gzip; about 10% to grow before a build fails. I5d (2026-11-22) took
  // the App chunk to about 602 KB with the desktop's keyboard, context menus and their words in both languages, and raised its budget to
  // 610 KB. The words of both languages are not in it but in the `locale` chunk beside it, so a Chinese chunk would not shrink it.
  // The bots' work items (2026-11-23) passed it; an assistant's details now load when the reader opens them (about 4 KB).
  // 0.3.49 (2026-12-11) reached 610.3 KB on Linux (609.3 KB on the Mac); the bot workbench's ledger list now loads when a workbench
  // first shows it (about 2.7 KB). Sizes are measured with pako's gzip, so the Mac and Linux report the same number: App 607.6 KB, entry 69.3 KB.
  // 0.3.53 (2026-12-12): the owner raised the App budget from 610 KB, set when the product was much smaller, to 616 KB. The IM round added the read position
  // and its divider, the connection title, notification previews, message search, the quiet update and the transcript watcher's search reach:
  // App 600.9 KB, about 15 KB under it. The sign-in entry is 66.6 KB: the image drafts' store left it in 0.3.52.
  // 0.3.51 reached 608.6 KB; the succession dialog and the file, image and browser previews now load as chunks of their own: App 597.3 KB.
  // 2026-12-15 (item 118): the App chunk had grown back to 609.5 KB. GFM is read without remark-gfm's Markdown writer (the
  // workbench never writes Markdown), a Host's Team calls and seats left the client's schemas, and the sheets and dialogs a person opens
  // (the command palette, the shortcuts, the favorites', rename and use dialogs, the bot and group sheets, a subagent's and a skill's
  // details, the conversation's search, the session's transfer dialog with its scanner) load as chunks of their own, warmed when the page
  // is idle, and the layout recorder loads with Settings, which starts it: App 587.9 KB, and the code the first paint loads (App and the chunks it imports) 773.1 -> 751.4 KB.
  // The budget fell from 616 KB to 598 KB, the new size and the 10 KB of headroom under which the build warns, so the first growth shows.
  // The build warns when a chunk is less than 10 KB under its budget (BUNDLE_HEADROOM_WARNING_BYTES).
  plugins: [react(), startChunkStyles('App'), launchScreen(), retryableImportsPlugin(), bundleBudget([{ chunk: 'entry', gzipBytes: 70_000 }, { chunk: 'App', gzipBytes: 598_000 }]),
    // The installed app's service worker (/sw.js) with this build's shell: the entry, the App chunk it loads at once and the screens the first paint leaves for later.
    appShellWorker({ worker: fileURLToPath(new URL('./src/app-shell/service-worker.ts', import.meta.url)), startChunks: ['App', 'SettingsPage', 'TraceView', 'ReplicaInspector', 'BoardList', 'SessionSuccessionDialog', 'FilePreview', 'ImageViewport', 'PreviewBrowser',
      'CommandPalette', 'ShortcutsSheet', 'FavoriteDialog', 'RenameSessionDialog', 'SessionUseDialog', 'NewBotSheet', 'RemoveBotSheet', 'GroupSheets', 'SubagentDetails',
      'TimelineSearch', 'AgentCommandDetails', 'SessionTransferDialog'] }), {
    name: 'agent-file-frame',
    configureServer(server) {
      server.middlewares.use(FILE_FRAME_PATH, (_request, response) => { response.writeHead(200, fileFrameHeaders); response.end(fileFrameDocument); });
    },
  }],
  // No modulepreload links for code-split JavaScript: WebKit keeps a failed `modulepreload` response for its URL across reloads and
  // navigations, so a chunk whose first fetch failed could never load again and the page stayed empty (O54). An `import()` that failed is
  // fetched again after a reload, which is how `loadChunkWithRecovery` recovers. A chunk's CSS is still loaded by the preload helper.
  build: { modulePreload: false },
  server: {
    proxy: {
      '/v1': {
        target: relayTarget,
        ws: true,
      },
    },
  },
});
