import { defineConfig } from 'vitest/config';
import { workspaceSource } from '../../scripts/lib/workspace-source.mjs';

export default defineConfig({ plugins: [workspaceSource()], test: { environment: 'node', include: ['e2e/session-letters.browser.ts', 'e2e/session-search.browser.ts', 'e2e/pending-send.browser.ts', 'e2e/timeline-scroll.browser.ts', 'e2e/browser-inventory.browser.ts', 'e2e/favorites.browser.ts', 'e2e/favorites-scroll.browser.ts', 'e2e/preview-groups.browser.ts', 'e2e/preview-subdomain.browser.ts', 'e2e/preview.browser.ts', 'e2e/markdown-images.browser.ts', 'e2e/file-resources.browser.ts', 'e2e/media-links.browser.ts', 'e2e/session-recovery.browser.ts', 'e2e/ui-primitives.browser.ts', 'e2e/timeline-tools.browser.ts', 'e2e/journal-replacement.browser.ts', 'e2e/device-store.browser.ts', 'e2e/device-store-refusal.browser.ts', 'e2e/session-control-refusals.browser.ts'],
  testTimeout: 30_000, hookTimeout: 15_000, maxWorkers: 1 } });
