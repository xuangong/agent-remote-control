import { createElement } from 'react';
import { expect, it } from 'vitest';
import { conversationUnchanged, hiddenConversationUnchanged, useLatestCallbacks } from './conversation-props.js';
import { renderHook } from '../test/render-hook.js';

const target = () => ({ hostId: 'h', providerId: 'p', nativeSessionId: 's', title: 'One' });
const props = (extra: Record<string, unknown> = {}) => ({ visible: false, active: true, folded: false, target: target(), entries: [target()],
  attachedSession: { ...target(), agentId: 'a' }, onSessionBound: () => {}, controls: createElement('span'), ...extra });

it('keeps a hidden conversation whose props were only rebuilt', () => {
  expect(hiddenConversationUnchanged(props(), props())).toBe(true);
});

it('renders a conversation that is or becomes shown', () => {
  expect(hiddenConversationUnchanged(props({ visible: true }), props({ visible: true }))).toBe(false);
  expect(hiddenConversationUnchanged(props(), props({ visible: true }))).toBe(false);
  expect(hiddenConversationUnchanged(props({ visible: true }), props())).toBe(false);
  // Visibility left to its default means shown.
  expect(hiddenConversationUnchanged(props({ visible: undefined }), props({ visible: undefined }))).toBe(false);
});

it('renders a hidden conversation whose lifecycle changed', () => {
  expect(hiddenConversationUnchanged(props(), props({ folded: true }))).toBe(false);
  expect(hiddenConversationUnchanged(props(), props({ active: false }))).toBe(false);
  expect(hiddenConversationUnchanged(props(), props({ target: { ...target(), nativeSessionId: 'other' } }))).toBe(false);
  expect(hiddenConversationUnchanged(props(), props({ attachedSession: undefined }))).toBe(false);
  expect(hiddenConversationUnchanged(props(), props({ mutationBlocked: true }))).toBe(false);
  expect(hiddenConversationUnchanged(props(), props({ entries: [target(), target()] }))).toBe(false);
});

it('compares objects other than plain data by identity', () => {
  class Replica {}
  const replica = new Replica();
  expect(hiddenConversationUnchanged(props({ replica }), props({ replica }))).toBe(true);
  expect(hiddenConversationUnchanged(props({ replica }), props({ replica: new Replica() }))).toBe(false);
});

it('keeps a shown conversation whose data, handlers and elements are the same, and renders it for any that changed', () => {
  const onSessionBound = () => {}, sessionPresentation = () => ({});
  const shown = (extra: Record<string, unknown> = {}) => props({ visible: true, onSessionBound, sessionPresentation, ...extra });
  expect(conversationUnchanged(shown(), shown())).toBe(true);
  expect(conversationUnchanged(shown(), shown({ target: { ...target(), title: 'Two' } }))).toBe(false);
  // A getter read while rendering counts by identity: a new one can give a new presentation.
  expect(conversationUnchanged(shown(), shown({ sessionPresentation: () => ({}) }))).toBe(false);
  expect(conversationUnchanged(shown(), shown({ controls: createElement('span', { title: 'other' }) }))).toBe(false);
  expect(conversationUnchanged(shown(), shown({ controls: createElement('b') }))).toBe(false);
  expect(conversationUnchanged(shown(), props({ onSessionBound, sessionPresentation }))).toBe(false);
  // Hidden on both sides it is the hidden rule: functions do not count.
  expect(conversationUnchanged(props({ sessionPresentation: () => ({}) }), props({ sessionPresentation: () => ({}) }))).toBe(true);
});

it('keeps event handlers stable and calling the newest one, while other functions keep their own identity', async () => {
  let step = 1;
  const getter = () => step;
  const hook = await renderHook(() => { const at = step; return useLatestCallbacks({ onPick: () => at, presentation: getter, visible: true }); });
  const first = hook.result.current;
  step = 2;
  await hook.rerender();
  expect(hook.result.current.onPick).toBe(first.onPick);
  expect(first.onPick()).toBe(2);
  expect(hook.result.current.presentation).toBe(getter);
});
