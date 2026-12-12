import { readFileSync } from 'node:fs';

import { Value } from '@sinclair/typebox/value';
import { describe, expect, it } from 'vitest';

import { TimelineDetail, TimelineDetailRequest } from './history.js';
import { hasDetail, ITEM_TITLE_MAX_CHARS, withoutDetail } from './item-detail.js';
import { decodeRemoteHostUplinkMessage } from './remote-host-uplink.js';
import { AgentTimelineItem } from './timeline.js';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/item-detail.v1.json', import.meta.url), 'utf8'));

describe('an item without its detail', () => {
  it.each(fixture.withoutDetail.map((vector: { name: string }) => [vector.name, vector]))('%s', (_name, vector) => {
    const { item, without, hasDetail: expected } = vector as { item: AgentTimelineItem; without: AgentTimelineItem; hasDetail: boolean };
    expect(Value.Check(AgentTimelineItem, item)).toBe(true);
    expect(withoutDetail(item)).toEqual(without);
    expect(Value.Check(AgentTimelineItem, withoutDetail(item))).toBe(true);
    expect(hasDetail(item)).toBe(expected);
    expect(withoutDetail(withoutDetail(item))).toEqual(without);
  });

  it('cuts the words that name a step, so a long command stays short', () => {
    const command = 'echo '.repeat(100);
    const kept = withoutDetail({ type: 'tool_call', callId: 'c', name: 'Bash', status: 'completed', error: null, detail: { type: 'shell', command } });
    expect(kept.type === 'tool_call' && kept.detail.type === 'shell' && kept.detail.command.length).toBe(ITEM_TITLE_MAX_CHARS);
  });
});

describe('the messages of details on the computer', () => {
  it('reads the valid detail requests and answers of the fixture, and none of the invalid ones', () => {
    for (const message of fixture.detailRequest.valid) expect(Value.Check(TimelineDetailRequest, message)).toBe(true);
    for (const message of fixture.detailRequest.invalid) expect(Value.Check(TimelineDetailRequest, message)).toBe(false);
    for (const message of fixture.detailAnswer.valid) expect(Value.Check(TimelineDetail, message)).toBe(true);
    for (const message of fixture.detailAnswer.invalid) expect(Value.Check(TimelineDetail, message)).toBe(false);
  });

  it('decodes the backfill messages of the Host uplink, and none of the invalid ones', () => {
    for (const message of fixture.uplink.valid) expect(decodeRemoteHostUplinkMessage(JSON.stringify(message)).status).toBe('ok');
    for (const message of fixture.uplink.invalid) expect(decodeRemoteHostUplinkMessage(JSON.stringify(message)).status).toBe('rejected');
  });
});
