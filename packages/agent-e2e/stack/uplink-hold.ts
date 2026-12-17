/**
 * A relay of the Controller's uplink that holds back the frames a flow names until the flow lets them through, so a flow can put an event of the
 * Controller before another one: for example the first read of which sessions are bots after a message that waited at the Relay.
 *
 * Contract. `startUplinkHold(target, holds)` listens on a free loopback port; `url` replaces the Relay's uplink address. Every connection is
 * passed to `target` with its path and authorization, and every frame both ways is passed on as it is, in order, except a frame from the
 * Controller matching `holds` or a frame from the Relay matching `holdsReply` while the hold is on: such frames wait, in order, until `release()`. `close()` ends every connection.
 */
import { WebSocket, WebSocketServer, type RawData } from 'ws';

export interface UplinkHold {
  readonly url: string;
  /** Lets the held frames through, in order, and holds nothing from now on. */
  release(): void;
  close(): Promise<void>;
}

export async function startUplinkHold(target: string, holds: (text: string) => boolean, holdsReply?: (text: string) => boolean): Promise<UplinkHold> {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0, perMessageDeflate: false });
  await new Promise<void>((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
  const port = (server.address() as { port: number }).port;
  let holding = true;
  const waiting: Array<() => void> = [];
  server.on('connection', (controller, request) => {
    const relay = new WebSocket(new URL(request.url ?? '/', target), { headers: request.headers.authorization ? { authorization: request.headers.authorization } : {}, perMessageDeflate: false });
    const toRelay: Array<{ data: RawData; binary: boolean }> = [];
    const sendToRelay = (data: RawData, binary: boolean) => { if (relay.readyState === WebSocket.OPEN) relay.send(data, { binary }); else toRelay.push({ data, binary }); };
    relay.on('open', () => { for (const frame of toRelay.splice(0)) relay.send(frame.data, { binary: frame.binary }); });
    controller.on('message', (data, binary) => {
      if (holding && !binary && holds(data.toString())) waiting.push(() => sendToRelay(data, binary));
      else sendToRelay(data, binary);
    });
    relay.on('message', (data, binary) => {
      const send = () => { if (controller.readyState === WebSocket.OPEN) controller.send(data, { binary }); };
      if (holding && !binary && holdsReply?.(data.toString())) waiting.push(send);
      else send();
    });
    const end = () => { controller.close(); relay.close(); };
    controller.on('close', end); relay.on('close', end);
    controller.on('error', end); relay.on('error', end);
  });
  return {
    url: `ws://127.0.0.1:${port}/ws/remote-host`,
    release() { holding = false; for (const send of waiting.splice(0)) send(); },
    async close() {
      for (const client of server.clients) client.terminate();
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}
