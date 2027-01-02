import { createServer } from 'node:net';

import { describe, expect, it } from '@gjsify/unit';

import {
  HEARING_VENDORS,
  hearingProtocol,
  HostedRecognizer,
  speechAccess,
  type HearingVendor,
  type StreamingFrame,
} from '@lotsman/core';

import { openHearingSocket } from '../../../src/frontends/gui/hearing-socket.ts';
import { FAKE_KEY } from '../../support/fake-elevenlabs.ts';

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** The app's socket is GJS's; Node has none that takes headers. */
export default async () => {
  if (!('imports' in globalThis)) return;
  const { fakeHearingServer } = await import('../../support/fake-hearing-server.ts');

  const recognizer = (api: string, key: string, vendor: HearingVendor = 'elevenlabs') =>
    new HostedRecognizer({
      protocol: hearingProtocol(vendor, api),
      access: async () => speechAccess(vendor, { key }),
      open: openHearingSocket,
      chosen: () => true,
      patience: 'normal',
      local: async () => null,
    });
  const hear = async (hearing: HostedRecognizer, loud: boolean, chunks: number): Promise<StreamingFrame> => {
    let frame: StreamingFrame = { text: '', endpoint: false };
    for (let i = 0; i < chunks; i++) {
      frame = hearing.accept(new Float32Array(1600).fill(loud ? 0.2 : 0));
      await sleep(10);
    }
    return frame;
  };
  const reason = (run: () => unknown): string => {
    try {
      run();
      return '';
    } catch (error) {
      return (error as Error).message;
    }
  };

  await describe('hearing over a real socket', async () => {
    for (const vendor of HEARING_VENDORS) {
      await it(`${vendor}: sends audio and gets words, with the key in the header only`, async () => {
        const server = await fakeHearingServer(vendor);
        try {
          server.script.says.push('Guten Morgen zusammen.');
          const hearing = recognizer(server.url, FAKE_KEY, vendor);
          await hear(hearing, true, 3);
          expect((await hear(hearing, false, 15)).text).toBe('Guten Morgen zusammen.');
          expect(server.asked.length).toBe(1);
          expect(server.asked[0]!.rightKey).toBe(true);
          expect(server.asked[0]!.url.includes(FAKE_KEY)).toBe(false);
          // Lost and found again.
          hearing.reset();
          server.script.says.push('Noch da.');
          server.cut();
          await hear(hearing, true, 2);
          expect((await hear(hearing, false, 25)).text).toBe('Noch da.');
          hearing.close();
        } finally {
          server.close();
        }
      });
      await it(`${vendor}: a wrong key is told from a dead address, and neither is shown`, async () => {
        const server = await fakeHearingServer(vendor);
        try {
          for (const [api, why] of [
            [server.url, 'does not accept the API key'],
            ['http://127.0.0.1:1', 'cannot be reached'],
          ] as const) {
            const hearing = recognizer(api, 'synthetic-key-0002', vendor);
            await sleep(300);
            const message = reason(() => hearing.accept(new Float32Array(160)));
            expect(message.includes(why)).toBe(true);
            expect(message.includes('synthetic') || message.includes('127.0.0.1')).toBe(false);
            hearing.close();
          }
        } finally {
          server.close();
        }
      });
    }
    await it('the key does not follow a redirect to another server', async () => {
      const listen = async (answer: () => string) => {
        const got: string[] = [];
        const server = createServer((socket) => {
          socket.on('error', () => undefined);
          socket.on('data', (data) => {
            got.push(data.toString());
            socket.end(answer());
          });
        });
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
        return { got, server, port: (server.address() as { port: number }).port };
      };
      const other = await listen(() => 'HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n');
      const first = await listen(
        () => `HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:${other.port}/\r\nContent-Length: 0\r\n\r\n`,
      );
      const hearing = recognizer(`http://127.0.0.1:${first.port}`, FAKE_KEY);
      await sleep(400);
      expect(first.got.join('').includes(FAKE_KEY)).toBe(true);
      expect(other.got.join('').includes(FAKE_KEY)).toBe(false);
      hearing.close();
      for (const { server } of [other, first]) server.close();
    });
  });
};
