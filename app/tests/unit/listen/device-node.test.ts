/**
 * Two `listen` peer nodes on loopback (ADR 0030, plan 2.2): pairing, a question mirrored to the
 * other device, a remote answer that the origin checks against the rights, first answer wins, and
 * a resend on reconnect. Real TLS channels, synthetic devices, no beacon (manual address only).
 */

import { createSocket } from 'node:dgram';
import { createServer, type AddressInfo } from 'node:net';

import { describe, expect, it } from '@gjsify/unit';

import {
  BeaconService,
  DeviceList,
  PairingSession,
  PeerEndpoint,
  PeerLink,
  generateIdentity,
} from '@gjsify/peer';
import type { DeviceIdentity } from '@gjsify/peer';
import {
  DEVICES_APP_ID,
  DeviceNode,
  answerQuestion,
  allowRights,
  type DeviceNodeOptions,
  type Question,
  type QuestionBook,
  type RunDeps,
} from '@lotsman/core';

const NOW = () => new Date();

function question(patch: Partial<Question>): Question {
  return {
    id: 'A1',
    user: 'me',
    task: 'backup',
    kind: 'permission',
    sessionId: 'ses_test',
    action: { tool: 'Test tool', kind: 'execute', digest: 'd'.repeat(64) },
    text: 'Allow the test tool?',
    createdAt: new Date(Date.now() - 60_000).toISOString(),
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    status: 'open',
    answer: null,
    answeredAt: null,
    resolution: null,
    ...patch,
  };
}

function memoryBook(initial: Question[] = []): QuestionBook {
  let list = initial;
  return { read: () => list.map((q) => ({ ...q })), write: (next) => void (list = next) };
}

async function until(check: () => boolean, what: string, ms = 8000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

async function freeUdpPort(): Promise<number> {
  const socket = createSocket('udp4');
  await new Promise<void>((resolve) => socket.bind(0, '127.0.0.1', resolve));
  const { port } = socket.address();
  await new Promise<void>((resolve) => socket.close(() => resolve()));
  return port;
}

/** Pair two fresh devices the way `lotsman devices pair` does: A shows a code, B scans it. */
async function pair(): Promise<{
  a: { identity: DeviceIdentity; list: DeviceList };
  b: { identity: DeviceIdentity; list: DeviceList };
}> {
  const a = { identity: generateIdentity(), list: new DeviceList() };
  const b = { identity: generateIdentity(), list: new DeviceList() };
  let session: PairingSession | undefined;
  const shower = new PeerEndpoint({
    identity: a.identity,
    app: DEVICES_APP_ID,
    name: 'Test Desktop',
    devices: a.list,
    pairing: () => session,
  });
  const port = await shower.listen(0, '127.0.0.1');
  session = new PairingSession({
    app: DEVICES_APP_ID,
    deviceId: a.identity.deviceId,
    fingerprint: a.identity.fingerprint,
    name: 'Test Desktop',
    addresses: [`127.0.0.1:${port}`],
  });
  const scanner = new PeerEndpoint({
    identity: b.identity,
    app: DEVICES_APP_ID,
    name: 'Test Phone',
    devices: b.list,
  });
  const { parsePairingUri } = await import('@gjsify/peer');
  await scanner.pair(parsePairingUri(session.uri));
  await scanner.close();
  await shower.close();
  return { a, b };
}

const FAST = { link: { baseDelayMs: 40, maxDelayMs: 200, staggerMs: 20 }, syncMs: 50 };

export default async () => {
  await describe('device node: an address given by hand', async () => {
    await it('is dialled at once, whatever the attempt at the old one waits for', async () => {
      const { a, b } = await pair();
      const make = (self: typeof a, name: string) =>
        new DeviceNode({
          identity: self.identity,
          devices: self.list,
          name,
          questions: memoryBook(),
          answer: () => Promise.reject(new Error('nobody asks here')),
          port: 0,
          host: '127.0.0.1',
          beacon: false,
          ...FAST,
        });
      // Takes the connection and never says a word, like a network that drops what goes there.
      const silent = createServer(() => undefined);
      await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
      const server = b.list.list()[0]!;
      for (const address of server.addresses) b.list.removeAddress(server.id, address);
      b.list.addAddress(server.id, `127.0.0.1:${(silent.address() as AddressInfo).port}`);
      const desktop = make(a, 'Test Desktop');
      const phone = make(b, 'Test Phone');
      const port = await desktop.start();
      await phone.start();
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(phone.connected(server.id)).toBe(false);

      const file = DeviceList.fromJSON(b.list.toJSON());
      file.addAddress(server.id, `127.0.0.1:${port}`);
      phone.refreshDevices(file);
      for (let i = 0; i < 300 && !phone.connected(server.id); i++)
        await new Promise((resolve) => setTimeout(resolve, 10));
      expect(phone.connected(server.id)).toBe(true);
      await phone.stop();
      await desktop.stop();
      silent.close();
    });
  });

  await describe('device node: a sign of a direct path', async () => {
    await it('reaches the link also while the device is connected', async () => {
      const { a, b } = await pair();
      const calls: string[] = [];
      const { discovered } = PeerLink.prototype;
      PeerLink.prototype.discovered = function (this: PeerLink) {
        calls.push(this.deviceId);
        discovered.call(this);
      };
      const make = (self: typeof a, name: string, beacon: DeviceNodeOptions['beacon']) =>
        new DeviceNode({
          identity: self.identity,
          devices: self.list,
          name,
          questions: memoryBook(),
          answer: () => Promise.reject(new Error('nobody asks here')),
          port: 0,
          host: '127.0.0.1',
          beacon,
          ...FAST,
        });
      const udp = await freeUdpPort();
      const desktop = make(a, 'Test Desktop', false);
      const phone = make(b, 'Test Phone', {
        beaconPort: udp,
        targets: [],
        bindAddress: '127.0.0.1',
        ipv4Only: true,
      });
      const server = b.list.list()[0]!;
      try {
        b.list.addAddress(server.id, `127.0.0.1:${await desktop.start()}`);
        await phone.start();
        await until(() => phone.connected(server.id), 'the channel');
        calls.length = 0;

        // A typed address that is new.
        const file = DeviceList.fromJSON(b.list.toJSON());
        file.addAddress(server.id, '127.0.0.1:9');
        phone.refreshDevices(file);
        expect(calls).toStrictEqual([server.id]);
        calls.length = 0;

        // A beacon.
        const beacon = new BeaconService({
          identity: a.identity,
          app: DEVICES_APP_ID,
          devices: a.list,
          port: () => desktop.port,
          beaconPort: await freeUdpPort(),
          sendPort: udp,
          targets: ['127.0.0.1'],
          bindAddress: '127.0.0.1',
          ipv4Only: true,
        });
        await beacon.start();
        try {
          beacon.announce();
          await until(() => calls.length > 0, 'the beacon');
          expect(calls[0]).toBe(server.id);
          expect(phone.connected(server.id)).toBe(true);
        } finally {
          beacon.stop();
        }
      } finally {
        PeerLink.prototype.discovered = discovered;
        await phone.stop();
        await desktop.stop();
      }
    });
  });

  await describe('device node: questions on every device', async () => {
    await it('mirrors a question, checks rights on a remote answer, first answer wins, resends on reconnect', async () => {
      const { a, b } = await pair();
      expect(a.list.list().length).toBe(1);
      expect(a.list.list()[0]!.rights.length).toBe(0); // pairing grants nothing
      const phone = a.list.list()[0]!;
      const desktop = b.list.list()[0]!;

      // Origin A holds the questions; its answer path is the real `answerQuestion`.
      const bookA = memoryBook([question({ id: 'A1' })]);
      const depsA = { questions: bookA, now: NOW, log: undefined } as unknown as RunDeps;
      const nodeA = new DeviceNode({
        identity: a.identity,
        devices: a.list,
        name: 'Test Desktop',
        questions: bookA,
        answer: (id, text) => answerQuestion(id, text, depsA),
        port: 0,
        host: '127.0.0.1',
        beacon: false,
        ...FAST,
      });
      const bookB = memoryBook();
      const makeB = () => {
        const node = new DeviceNode({
          identity: b.identity,
          devices: b.list,
          name: 'Test Phone',
          questions: bookB,
          answer: async () => {
            throw new Error('B owns no question here');
          },
          port: 0,
          host: '127.0.0.1',
          beacon: false,
          ...FAST,
        });
        return node;
      };
      let nodeB = makeB();
      const portA = await nodeA.start();
      // B reaches A by its manual address; A never needs one for B (B dials).
      b.list.addAddress(desktop.id, `127.0.0.1:${portA}`);
      await nodeB.start();
      await until(() => nodeA.connected(phone.id) && nodeB.connected(desktop.id), 'the channel');

      // Without `view` nothing is sent.
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(bookB.read().length).toBe(0);

      // A turns `view` on for the phone: the open question arrives as a mirror, marked with its origin.
      allowRights(a.list, phone.id, ['view']);
      await until(() => bookB.read().length === 1, 'the mirror');
      const mirror = bookB.read()[0]!;
      expect(mirror.id).toBe('R1');
      expect(mirror.origin).toStrictEqual({ device: desktop.id, name: 'Test Desktop', id: 'A1' });
      expect(mirror.text).toBe('Allow the test tool?');
      expect(mirror.sessionId).toBe('');
      expect(mirror.action).toBeNull();

      // No `grant`: the origin refuses, nothing changed, no token.
      const refused = await answerQuestion('R1', 'yes', {
        questions: bookB,
        now: NOW,
        forward: nodeB.forward,
      } as unknown as RunDeps);
      expect(refused.mode).toBe('invalid');
      expect(bookA.read()[0]!.status).toBe('open');
      expect(bookB.read()[0]!.status).toBe('open');

      // `reply` alone does not carry a permission either.
      allowRights(a.list, phone.id, ['reply']);
      const stillRefused = await answerQuestion('R1', 'yes', {
        questions: bookB,
        now: NOW,
        forward: nodeB.forward,
      } as unknown as RunDeps);
      expect(stillRefused.mode).toBe('invalid');
      expect(bookA.read()[0]!.status).toBe('open');

      // With `grant` the answer goes through `answerQuestion` on the origin.
      allowRights(a.list, phone.id, ['grant']);
      const taken = await answerQuestion('R1', 'yes', {
        questions: bookB,
        now: NOW,
        forward: nodeB.forward,
      } as unknown as RunDeps);
      expect(taken.mode).toBe('allowed');
      expect(bookA.read()[0]!.status).toBe('answered');
      expect(bookA.read()[0]!.answer).toBe('yes');
      await until(() => bookB.read()[0]!.status === 'answered', 'the resolution');
      expect(bookB.read()[0]!.resolution).toBe('answered on Test Phone');

      // The first answer wins: A answers a second question locally before the phone does.
      bookA.write([...bookA.read(), question({ id: 'A2', text: 'Second?' })]);
      await until(() => bookB.read().length === 2, 'the second mirror');
      const second = bookB.read().find((q) => q.origin?.id === 'A2')!;
      await answerQuestion('A2', 'no', depsA);
      const late = await answerQuestion(second.id, 'yes', {
        questions: bookB,
        now: NOW,
        forward: nodeB.forward,
      } as unknown as RunDeps);
      expect(late.mode).toBe('dropped');
      expect(bookA.read().find((q) => q.id === 'A2')!.answer).toBe('no');
      await until(
        () => bookB.read().find((q) => q.id === second.id)!.status === 'answered',
        'the local answer shown',
      );
      expect(bookB.read().find((q) => q.id === second.id)!.resolution).toBe('answered on Test Desktop');

      // Reconnect: B goes away, A asks again, B comes back and gets every open question once.
      await nodeB.stop();
      bookA.write([...bookA.read(), question({ id: 'A3', kind: 'reply', action: null, text: 'Third?' })]);
      nodeB = makeB();
      await nodeB.start();
      await until(() => bookB.read().some((q) => q.origin?.id === 'A3'), 'the resend');
      expect(bookB.read().filter((q) => q.origin?.id === 'A3').length).toBe(1);
      expect(bookB.read().filter((q) => q.origin?.id === 'A1').length).toBe(1); // no duplicate mirror

      await nodeA.stop();
    });

    await it('a question answered while the device was away closes its mirror when it is back (#358)', async () => {
      const { a, b } = await pair();
      const phone = a.list.list()[0]!;
      const desktop = b.list.list()[0]!;
      allowRights(a.list, phone.id, ['view']);
      const bookA = memoryBook([question({ id: 'A1', kind: 'reply', action: null })]);
      const depsA = { questions: bookA, now: NOW, log: undefined } as unknown as RunDeps;
      const node = (identity: DeviceIdentity, devices: DeviceList, book: QuestionBook, name: string) =>
        new DeviceNode({
          identity,
          devices,
          name,
          questions: book,
          answer: (id, text) => answerQuestion(id, text, depsA),
          port: 0,
          host: '127.0.0.1',
          beacon: false,
          ...FAST,
        });
      const nodeA = node(a.identity, a.list, bookA, 'Test Desktop');
      const bookB = memoryBook();
      let nodeB = node(b.identity, b.list, bookB, 'Test Phone');
      b.list.addAddress(desktop.id, `127.0.0.1:${await nodeA.start()}`);
      await nodeB.start();
      await until(() => bookB.read().length === 1, 'the mirror');
      await nodeB.stop();
      // Closed on the origin while the phone is away (here: the task's question is cancelled there).
      await answerQuestion('A1', 'done', depsA);
      expect(bookA.read()[0]!.status).not.toBe('open');
      expect(bookB.read()[0]!.status).toBe('open');
      nodeB = node(b.identity, b.list, bookB, 'Test Phone');
      await nodeB.start();
      await until(() => nodeA.connected(phone.id) && nodeB.connected(desktop.id), 'the reconnect', 3000);
      await until(() => bookB.read()[0]!.status !== 'open', 'the close after reconnect', 1500);
      await nodeB.stop();
      await nodeA.stop();
    });

    await it('mirrors when the origin is the side that dialled', async () => {
      // The first real run: the desktop (origin) dialled the phone; the phone never dialled.
      const { a, b } = await pair();
      const phone = a.list.list()[0]!;
      allowRights(a.list, phone.id, ['view']);
      const expired = question({
        id: 'A0',
        expiresAt: new Date(Date.now() - 86_400_000).toISOString(),
      });
      const bookA = memoryBook([expired, question({ id: 'A1' })]);
      const bookB = memoryBook();
      const nodeB = new DeviceNode({
        identity: b.identity,
        devices: b.list,
        name: 'Test Phone',
        questions: bookB,
        answer: async () => {
          throw new Error('B owns no question here');
        },
        port: 0,
        host: '127.0.0.1',
        beacon: false,
        ...FAST,
      });
      const portB = await nodeB.start();
      a.list.addAddress(phone.id, `127.0.0.1:${portB}`);
      const nodeA = new DeviceNode({
        identity: a.identity,
        devices: a.list,
        name: 'Test Desktop',
        questions: bookA,
        answer: async () => {
          throw new Error('unused');
        },
        port: 0,
        host: '127.0.0.1',
        beacon: false,
        ...FAST,
      });
      await nodeA.start();
      await until(() => nodeA.connected(phone.id) && nodeB.connected(b.list.list()[0]!.id), 'the channel');
      await until(() => bookB.read().length === 1, 'the mirror on the accepting side');
      // A question still marked open past its expiry is not open: it is never sent (the 2026-12-13
      // run had only such questions, which `lotsman questions --all` printed as "open").
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(bookB.read().length).toBe(1);
      expect(bookB.read()[0]!.origin?.id).toBe('A1');
      await nodeA.stop();
      await nodeB.stop();
    });

    await it('drops a malformed question from the wire', async () => {
      // The wire parsers drop anything that is not a well-formed question.
      const { parseWireQuestion } = await import('@lotsman/core');
      expect(parseWireQuestion({ id: 'x' })).toBeNull();
      expect(parseWireQuestion(null)).toBeNull();
      expect(
        parseWireQuestion({
          id: 'A1',
          user: 'me',
          task: 't',
          kind: 'agent',
          text: 'hi',
          createdAt: new Date().toISOString(),
          expiresAt: new Date().toISOString(),
        }),
      ).toBeNull();
    });
  });
};
