// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { MessageSearchScope } from './useMessageSearch.js';
import { searchMessageResults } from './message-search-sources.js';

afterEach(() => vi.unstubAllGlobals());

const scope = { baseUrl: 'https://relay.example/', sessionEntries: [], botRoster: { sections: [] } } as unknown as MessageSearchScope;
const answerWith = (extra: Record<string, unknown>) => vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
  matches: [{ hostId: 'h', providerId: 'codex', nativeSessionId: 's', itemKey: 'm1', at: 5, snippet: { text: 'x', highlights: [] } }], complete: true, ...extra,
}), { status: 200 })));

describe('the palette\'s message results from the Relay', () => {
  it('carry the reach of a search, the time from which a transcript watcher covers every chat', async () => {
    answerWith({ reach: 1_700_000_000_000 });
    const answer = await searchMessageResults('x', new AbortController().signal, () => scope, () => undefined);
    expect(answer).toMatchObject({ offline: false, reach: 1_700_000_000_000 });
    expect(answer.results).toHaveLength(1);
  });

  it('carry no reach when the Relay sends none', async () => {
    answerWith({});
    const answer = await searchMessageResults('x', new AbortController().signal, () => scope, () => undefined);
    expect(answer.reach).toBeUndefined();
  });
});
