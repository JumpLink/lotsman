/**
 * `FakeHearingSession` behind a real WebSocket on 127.0.0.1. **GJS only**: the server is Soup's, taken from `imports`
 * when it is started, so that a bundle for Node holds no trace of it.
 */
import type Soup from '@girs/soup-3.0';

import type { HearingVendor } from '@lotsman/core';

import { FAKE_KEY } from './fake-elevenlabs.ts';
import { FakeHearingSession, hearingScript, type HearingScript } from './fake-hearing.ts';

export interface FakeHearingServer {
  /** As `http://`: the address the protocol is given. */
  readonly url: string;
  readonly script: HearingScript;
  readonly sessions: FakeHearingSession[];
  /** The paths asked for, with what was sent along; a wrong key gets no further. */
  readonly asked: Array<{ url: string; rightKey: boolean }>;
  /** Ends every connection, as a lost network does. */
  cut(): void;
  close(): void;
}

const PATHS: Readonly<Record<HearingVendor, string>> = {
  elbic: '/v1/audio/transcriptions/stream',
  mistral: '/v1/audio/transcriptions/realtime',
  elevenlabs: '/v1/speech-to-text/realtime',
};

export async function fakeHearingServer(vendor: HearingVendor = 'elevenlabs'): Promise<FakeHearingServer> {
  const script = hearingScript([], vendor);
  const sessions: FakeHearingSession[] = [];
  const asked: FakeHearingServer['asked'] = [];
  const { gi } = (globalThis as unknown as { imports: { gi: { Soup: typeof Soup } } }).imports;
  const server = new gi.Soup.Server();
  const open = new Set<Soup.WebsocketConnection>();
  const path = PATHS[vendor];
  const [header, value] =
    vendor === 'elevenlabs' ? ['xi-api-key', FAKE_KEY] : ['Authorization', `Bearer ${FAKE_KEY}`];
  server.add_handler(path, (_server, message) => {
    const rightKey = message.get_request_headers().get_one(header!) === value;
    asked.push({ url: message.get_uri().to_string(), rightKey });
    if (!rightKey) message.set_status(401, null);
  });
  server.add_websocket_handler(path, null, null, (_server, _message, _path, socket) => {
    open.add(socket);
    const send = (text: string): void => {
      if (socket.get_state() === gi.Soup.WebsocketState.OPEN) socket.send_text(text);
      if (script.refuse) socket.close(1000, null);
    };
    const session = new FakeHearingSession(script, send);
    sessions.push(session);
    socket.connect('message', (_socket, _type, data) =>
      session.receive(new TextDecoder().decode(data.toArray())),
    );
    socket.connect('closed', () => open.delete(socket));
  });
  server.listen_local(0, gi.Soup.ServerListenOptions.IPV4_ONLY);
  return {
    url: `http://127.0.0.1:${server.get_uris()[0]!.get_port()}`,
    script,
    sessions,
    asked,
    cut: () => {
      for (const socket of open) socket.get_io_stream().close(null);
    },
    close: () => server.disconnect(),
  };
}
