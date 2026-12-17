/**
 * Files across devices (ADR 0036): the `files` right, the caps, the inbox with its sidecar and its
 * expiry. Two real nodes on loopback and a temporary state directory; synthetic bytes only.
 */

import { describe, expect, it } from '@gjsify/unit';

import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { DeviceList, PairingSession, PeerEndpoint, generateIdentity, parsePairingUri } from '@gjsify/peer';
import type { DeviceIdentity } from '@gjsify/peer';
import {
  DEVICES_APP_ID,
  DeviceNode,
  FILE_MAX_BYTES,
  FILE_RETENTION_MS,
  INBOX_MAX_BYTES,
  allowRights,
  parseRights,
  type QuestionBook,
} from '@lotsman/core';

import { FileInbox, isPictureName } from '../../../src/core/file-inbox.ts';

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
  await scanner.pair(parsePairingUri(session.uri));
  await scanner.close();
  await shower.close();
  return { a, b };
}

const FAST = { link: { baseDelayMs: 40, maxDelayMs: 200, staggerMs: 20 }, syncMs: 50 };
const book: QuestionBook = { read: () => [], write: () => undefined } as unknown as QuestionBook;

async function until(check: () => boolean, ms = 8000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return true;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return check();
}

const failure = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
    return '';
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
};

export default async () => {
  await describe('files across devices (ADR 0036)', async () => {
    await it('files is a right like the others, and all includes it', async () => {
      expect(parseRights(['files']).rights).toStrictEqual(['files']);
      expect(parseRights(['all']).rights).toContain('files');
      expect(FILE_MAX_BYTES).toBe(64 * 1024 * 1024);
      expect(INBOX_MAX_BYTES).toBe(512 * 1024 * 1024);
      expect(FILE_RETENTION_MS).toBe(7 * 24 * 60 * 60 * 1000);
    });

    await it('the inbox caps a device, keeps the sender name apart, and forgets after 7 days', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'lotsman-inbox-'));
      try {
        let now = new Date('2026-12-17T10:00:00.000Z');
        const inbox = new FileInbox(dir, () => now);
        const first = inbox.accept('dev_a', { tid: 'a'.repeat(32), name: '../../etc/passwd', size: 10 });
        expect(first.accept).toBe(true);
        if (!first.accept) return;
        expect(first.dir).toBe(join(dir, 'dev_a'));
        expect(first.maxBytes).toBe(FILE_MAX_BYTES);
        const path = join(first.dir, 'a'.repeat(32));
        writeFileSync(path, 'synthetic!');
        inbox.received(
          'dev_a',
          'Test Phone',
          { tid: 'a'.repeat(32), name: '../../etc/passwd', size: 10 },
          path,
        );
        const listed = inbox.list();
        expect(listed.length).toBe(1);
        expect(listed[0]!.name).toBe('passwd');
        expect(listed[0]!.from).toBe('Test Phone');
        expect(listed[0]!.path).toBe(path);
        expect(statSync(path).mode & 0o777).toBe(0o600);
        expect(inbox.used('dev_a')).toBe(10);
        // Too large for the room left on this device.
        expect(inbox.accept('dev_a', { tid: 'b'.repeat(32), name: 'x', size: INBOX_MAX_BYTES }).accept).toBe(
          false,
        );
        expect(
          inbox.accept('dev_b', { tid: 'c'.repeat(32), name: 'x', size: FILE_MAX_BYTES + 1 }).accept,
        ).toBe(false);
        now = new Date(now.getTime() + FILE_RETENTION_MS + 1);
        expect(inbox.prune()).toBe(1);
        expect(inbox.list().length).toBe(0);
        expect(inbox.used('dev_a')).toBe(0);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    await it('save as moves a file out and the inbox forgets it; attach knows a picture by its name', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'lotsman-inbox-'));
      try {
        const inbox = new FileInbox(join(dir, 'inbox'));
        const tid = 'd'.repeat(32);
        const decision = inbox.accept('dev_a', { tid, name: 'photo.PNG', size: 10 });
        if (!decision.accept) throw new Error('refused');
        const path = join(decision.dir, tid);
        writeFileSync(path, 'synthetic!');
        inbox.received('dev_a', 'Test Phone', { tid, name: 'photo.PNG', size: 10 }, path);
        expect(inbox.find('dev_a', tid)?.name).toBe('photo.PNG');
        expect(inbox.find('dev_a', '../x')).toBeNull();
        expect(isPictureName('photo.PNG')).toBe(true);
        expect(isPictureName('notes.txt')).toBe(false);
        const target = join(dir, 'saved.png');
        inbox.saveAs('dev_a', tid, target);
        expect(readFileSync(target, 'utf8')).toBe('synthetic!');
        expect(inbox.list().length).toBe(0);
        expect(inbox.find('dev_a', tid)).toBeNull();
        expect(() => inbox.saveAs('dev_a', tid, join(dir, 'again.png'))).toThrow();
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    await it('a file goes to a device that gave files, never to one that did not', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'lotsman-files-'));
      const { a, b } = await pair();
      const phone = a.list.list()[0]!;
      const desktop = b.list.list()[0]!;
      const inbox = new FileInbox(join(dir, 'inbox'));
      const nodeA = new DeviceNode({
        identity: a.identity,
        devices: a.list,
        name: 'Test Desktop',
        questions: book,
        answer: async () => ({ mode: 'invalid', message: '', question: null, run: null }),
        files: {
          accept: (device, offer) => inbox.accept(device.id, offer),
          received: (device, offer, path) => inbox.received(device.id, device.name, offer, path),
        },
        port: 0,
        host: '127.0.0.1',
        beacon: false,
        log: () => undefined,
        ...FAST,
      });
      const nodeB = new DeviceNode({
        identity: b.identity,
        devices: b.list,
        name: 'Test Phone',
        questions: book,
        answer: async () => ({ mode: 'invalid', message: '', question: null, run: null }),
        port: 0,
        host: '127.0.0.1',
        beacon: false,
        log: () => undefined,
        ...FAST,
      });
      try {
        const port = await nodeA.start();
        b.list.addAddress(desktop.id, `127.0.0.1:${port}`);
        await nodeB.start();
        expect(await until(() => nodeB.connected(desktop.id))).toBe(true);
        const source = join(dir, 'note.txt');
        writeFileSync(source, 'synthetic note');
        expect(await failure(nodeB.sendFile(desktop.id, source))).toContain('files');
        expect(inbox.list().length).toBe(0);
        allowRights(a.list, phone.id, ['files']);
        await nodeB.sendFile(desktop.id, source);
        expect(await until(() => inbox.list().length === 1)).toBe(true);
        const got = inbox.list()[0]!;
        expect(got.name).toBe('note.txt');
        expect(got.from).toBe('Test Phone');
        expect(readFileSync(got.path, 'utf8')).toBe('synthetic note');
      } finally {
        await nodeB.stop();
        await nodeA.stop();
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });
};
