// A bot's message that links the media it produced on its computer (item 106): a video, a picture, an audio file, a clip that
// is gone and a web page, with the picture also shown inline. Bot mode as the app lays it out: the provider of file previews
// wraps both modes, and Window mode, whose preview outlet sits in its own workspace, is hidden behind Bot mode.
// ?layout=window shows the same message in Window mode's workspace instead.
import { createRoot } from 'react-dom/client';
import type { ResourceBinding, ResourceResponseState } from '@orchardworks/agent-remote-protocol';
import { HttpPreviewClient, type AgentReplicaState } from '@orchardworks/agent-client';
import { LocaleProvider, PreviewProvider, PreviewWorkspace } from '@orchardworks/agent-client-web/react';
import { deviceChoices } from '../../src/kernel/device-choices.js';
import { MotionProvider } from '@orchardworks/agent-client-web/primitives';
import { LabWorkbench } from '../../src/conversation/LabWorkbench.js';
import { ToastProvider } from '../../src/kernel/Toast.js';
import { replicaState } from '../../src/test/fixtures.js';
import '../../src/session-view-styles';
import { BotFixture } from './assistant-layouts.js';

const params = new URLSearchParams(location.search);
const base64 = async (name: string) => {
  const bytes = new Uint8Array(await (await fetch(new URL(`./${name}`, import.meta.url))).arrayBuffer());
  return { bytes: bytes.length, base64: btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join('')) };
};
const [clip, frame, tone] = await Promise.all([base64('media-clip.mp4'), base64('media-preview.jpg'), base64('media-tone.m4a')]);
const file = (mediaType: string, { bytes, base64: contentBase64 }: { bytes: number; base64: string }, extra = {}): ResourceResponseState =>
  ({ status: 'available', mediaType, byteLength: bytes, sha256: mediaType, contentBase64, ...extra });
/** What the Host answers for each path the message names, as its file reader would. */
const files: Record<string, ResourceResponseState> = {
  '/work/Hedong/clip.mp4': file('video/mp4', clip),
  '/work/Hedong/preview.jpg': file('image/jpeg', frame, { imageDimensions: { width: 320, height: 180 } }),
  './tone.m4a': file('audio/mp4', tone),
  './gone.mp4': { status: 'unavailable', reason: 'Local resource does not exist.' },
};
/** Paths read so far, for the spec. */
const reads: string[] = [];
Object.assign(window, { mediaReads: reads });
const resolveResource = async (locator: string): Promise<ResourceBinding> => ({ locator, resourceId: `media:${locator}`, status: 'available' });
const requestResource = async (binding: ResourceBinding): Promise<ResourceResponseState> => {
  reads.push(binding.locator);
  return files[binding.locator] ?? { status: 'unavailable', reason: 'Local resource does not exist.' };
};

const markdown = [
  '## The film is ready',
  '[▶ Watch the film](/work/Hedong/clip.mp4) · [See a frame](/work/Hedong/preview.jpg) · [Hear the tone](./tone.m4a) · [Old cut]( ./gone.mp4 ) · [Web page](https://example.com/)',
  '![Frame preview](/work/Hedong/preview.jpg)',
  'Warm illustrated style, with narration and music.',
].join('\n\n');
const state: AgentReplicaState = {
  ...replicaState,
  agent: { ...replicaState.agent!, status: 'idle', activeTurn: null },
  timeline: { ...replicaState.timeline, hasOlder: false, nextSeq: 3, entries: [
    { providerId: 'recorded', seqStart: 1, seqEnd: 1, timestamp: '2026-12-14T02:40:00Z', sourceSeqRanges: [], collapsed: [], resources: [],
      item: { type: 'user_message', text: 'Make a short film of the story.' } },
    { providerId: 'recorded', seqStart: 2, seqEnd: 2, timestamp: '2026-12-14T02:44:00Z', sourceSeqRanges: [], collapsed: [], resources: [],
      item: { type: 'assistant_message', text: markdown } },
  ] },
};

localStorage.setItem('agent-remote:process-mode', 'concise');
const conversation = <LabWorkbench state={state} sessionStatus="ready" actions={{ sendMessage: async () => {}, resolveResource, requestResource }} />;
const previews = new HttpPreviewClient('http://fixture/');

function Fixture() {
  // Window mode's workspace keeps its preview outlet; in Bot mode the app hides it, as WorkbenchView does.
  const windowMode = params.get('layout') === 'window';
  return <PreviewProvider client={previews} hostId="mac" canManage={false} enabled={false}>
    <main hidden={!windowMode} {...(!windowMode ? { inert: '' } : {})} data-workbench-mode="window">
      <PreviewWorkspace style={{ height: '100dvh' }} resourceScope="window">{windowMode ? conversation : null}</PreviewWorkspace>
    </main>
    {windowMode ? null : <ToastProvider><BotFixture conversation={() => conversation} /></ToastProvider>}
  </PreviewProvider>;
}

createRoot(document.getElementById('root')!).render(<LocaleProvider language={deviceChoices().language}><MotionProvider><Fixture /></MotionProvider></LocaleProvider>);
