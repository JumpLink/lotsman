/**
 * Two `listen` peer nodes on loopback (ADR 0030, plan 2.2): pairing, a question mirrored to the
 * other device, a remote answer that the origin checks against the rights, first answer wins, and
 * a resend on reconnect. Real TLS channels, synthetic devices, no beacon (manual address only).
 */

import { describe, expect, it } from '@gjsify/unit';

import { DeviceList, PairingSession, PeerEndpoint, generateIdentity } from '@gjsify/peer';
import type { DeviceIdentity } from '@gjsify/peer';
import {
  DEVICES_APP_ID,
  DeviceNode,
  answerQuestion,
  allowRights,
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

    await it('graces a brief channel swap and logs connected only on a state change', async () => {
      const { a, b } = await pair();
      const phone = a.list.list()[0]!;
      const desktop = b.list.list()[0]!;
      let t = Date.parse('2026-01-01T00:00:00.000Z');
      const logs: string[] = [];
      const nodeA = new DeviceNode({
        identity: a.identity,
        devices: a.list,
        name: 'Test Desktop',
        questions: memoryBook(),
        answer: async () => {
          throw new Error('unused');
        },
        port: 0,
        host: '127.0.0.1',
        beacon: false,
        now: () => new Date(t),
        onlineGraceMs: 3000,
        log: (line) => logs.push(line),
        ...FAST,
      });
      const makeB = () =>
        new DeviceNode({
          identity: b.identity,
          devices: b.list,
          name: 'Test Phone',
          questions: memoryBook(),
          answer: async () => {
            throw new Error('unused');
          },
          port: 0,
          host: '127.0.0.1',
          beacon: false,
          ...FAST,
        });
      let nodeB = makeB();
      const portA = await nodeA.start();
      b.list.addAddress(desktop.id, `127.0.0.1:${portA}`);
      await nodeB.start();
      const connectedLogs = () => logs.filter((line) => line.includes(': connected')).length;
      await until(() => nodeA.connected(phone.id) && connectedLogs() === 1, 'first connect');
      const online = () => nodeA.presence().find((d) => d.id === phone.id)?.connected === true;

      // A swap inside the grace: the channel is gone, presence stays online, no new log line.
      await nodeB.stop();
      await until(() => !nodeA.connected(phone.id), 'the first channel to close');
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(online()).toBe(true);
      nodeB = makeB();
      await nodeB.start();
      await until(() => nodeA.connected(phone.id), 'the swap channel');
      expect(online()).toBe(true);
      expect(connectedLogs()).toBe(1);

      // A loss longer than the grace goes offline; coming back logs "connected" again.
      await nodeB.stop();
      await until(() => !nodeA.connected(phone.id), 'the channel to close');
      await new Promise((resolve) => setTimeout(resolve, 50));
      t += 3000;
      expect(online()).toBe(false);
      nodeB = makeB();
      await nodeB.start();
      await until(() => nodeA.connected(phone.id) && connectedLogs() === 2, 'the reconnect');
      expect(online()).toBe(true);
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
