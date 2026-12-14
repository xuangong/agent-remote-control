// A bot's message that links the media it produced on its computer (item 106): a video, a picture, an audio file, a clip that
// is gone and a web page, with the picture also shown inline. Bot mode as the app lays it out: the provider of file previews
// wraps both modes, and Window mode, whose preview outlet sits in its own workspace, is hidden behind Bot mode.
// ?layout=window shows the same message in Window mode's workspace instead. ?codec=webm gives the film and the tone as WebM (VP9,
// Opus) and Ogg (Opus), for a browser without H.264 and AAC (Playwright's Chromium on Linux); the default is the iPhone's MP4 and M4A.
import { createRoot } from 'react-dom/client';
import type { ResourceBinding, ResourceRangeState, ResourceResponseState } from '@orchardworks/agent-remote-protocol';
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
const webm = params.get('codec') === 'webm';
const clipName = webm ? 'clip.webm' : 'clip.mp4', toneName = webm ? 'tone.ogg' : 'tone.m4a';
const [clip, frame, tone] = await Promise.all([base64(webm ? 'media-clip.webm' : 'media-clip.mp4'), base64('media-preview.jpg'), base64(webm ? 'media-tone.ogg' : 'media-tone.m4a')]);
const file = (mediaType: string, { bytes, base64: contentBase64 }: { bytes: number; base64: string }, extra = {}): ResourceResponseState =>
  ({ status: 'available', mediaType, byteLength: bytes, sha256: mediaType, contentBase64, ...extra });
/** What the Host answers for each path the message names, as its file reader would. */
const files: Record<string, ResourceResponseState> = {
  [`/work/Hedong/${clipName}`]: file(webm ? 'video/webm' : 'video/mp4', clip),
  '/work/Hedong/preview.jpg': file('image/jpeg', frame, { imageDimensions: { width: 320, height: 180 } }),
  [`./${toneName}`]: file(webm ? 'audio/ogg' : 'audio/mp4', tone),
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

/** Parts of the audio and video, as the Host's reader answers `resource_range_request`. */
const readResourceRange = async (locator: string, _source: string | undefined, offset: number, length: number): Promise<ResourceRangeState> => {
  reads.push(`${locator}@${offset}`);
  const held = files[locator];
  if (held?.status !== 'available' || !/^(?:audio|video)\//.test(held.mediaType)) return { status: 'unavailable', reason: 'Local resource is not audio or video.' };
  const bytes = atob(held.contentBase64);
  return { status: 'available', mediaType: held.mediaType, byteLength: bytes.length, version: held.sha256, offset, contentBase64: btoa(bytes.slice(offset, offset + length)) };
};

const markdown = [
  '## The film is ready',
  `[▶ Watch the film](/work/Hedong/${clipName}) · [See a frame](/work/Hedong/preview.jpg) · [Hear the tone](./${toneName}) · [Old cut]( ./gone.mp4 ) · [Web page](https://example.com/)`,
  '![Frame preview](/work/Hedong/preview.jpg)',
  'Warm illustrated style, with narration and music.',
].join('\n\n');
/** Talk before and after the message, so the conversation scrolls and the message sits in the middle of it. */
const talk = (from: number) => Array.from({ length: 6 }, (_, index) => ({ providerId: 'recorded', seqStart: from + index, seqEnd: from + index,
  timestamp: from < 7 ? '2026-12-14T02:30:00Z' : '2026-12-14T02:46:00Z', sourceSeqRanges: [], collapsed: [], resources: [],
  item: { type: 'assistant_message' as const, text: `Note ${from + index}. ${'The story goes on along the river past the village. '.repeat(5)}` } }));
const state: AgentReplicaState = {
  ...replicaState,
  agent: { ...replicaState.agent!, status: 'idle', activeTurn: null },
  timeline: { ...replicaState.timeline, hasOlder: false, nextSeq: 15, entries: [
    ...talk(1),
    { providerId: 'recorded', seqStart: 7, seqEnd: 7, timestamp: '2026-12-14T02:40:00Z', sourceSeqRanges: [], collapsed: [], resources: [],
      item: { type: 'user_message', text: 'Make a short film of the story.' } },
    { providerId: 'recorded', seqStart: 8, seqEnd: 8, timestamp: '2026-12-14T02:44:00Z', sourceSeqRanges: [], collapsed: [], resources: [],
      item: { type: 'assistant_message', text: markdown } },
    ...talk(9),
  ] },
};

localStorage.setItem('agent-remote:process-mode', 'concise');
const conversation = <LabWorkbench state={state} sessionStatus="ready" actions={{ sendMessage: async () => {}, resolveResource, requestResource, readResourceRange }} />;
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
