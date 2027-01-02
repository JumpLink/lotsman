/**
 * Copying settings over real encrypted channels (ADR 0070): two paired nodes with files of their own, directly and
 * through a relay, and with `listen` holding the phone's node. Loopback only, keyrings in memory.
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from '@gjsify/unit';
import {
  LinkCaller,
  SessionService,
  connectLink,
  copyRelay,
  denyRights,
  linkedDevices,
  listenLink,
  serveHostLink,
  type DeviceDesk,
  type Principal,
} from '@lotsman/core';

import { copyDevice, key } from '../../support/copy-device.ts';
import { hasRoom, nodeIn, pause, twoDevices, until, withRelay } from '../../support/two-devices.ts';

const SPOKEN = {
  hearing: { provider: 'elbic' },
  speech: { provider: 'elevenlabs', voice: 'voice-1', voiceName: 'Anna' },
} as const;

const folder = (dir: string): string => {
  mkdirSync(dir, { recursive: true });
  return dir;
};

async function inFolder(body: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'lotsman-copy-nodes-'));
  try {
    await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

type Dirs = Awaited<ReturnType<typeof twoDevices>>['dirs'];

/** Both nodes on the files of two paired devices, each with the window's half on it. */
function nodesOn(dir: string, dirs: Dirs) {
  const pcNode = nodeIn(dirs.desktop, 'Test Desktop', undefined, undefined, (r) => pc.host.receive(r));
  const phoneNode = nodeIn(dirs.phone, 'Test Phone', undefined, undefined, (r) => phone.host.receive(r));
  const pc: ReturnType<typeof copyDevice> = copyDevice(folder(join(dir, 'pc-settings')), 'Test Desktop', {
    settings: SPOKEN,
    keys: { elbic: key('elbic') },
    call: (device, method, params) => pcNode.node.copyCall(device, method, params),
  });
  const phone: ReturnType<typeof copyDevice> = copyDevice(folder(join(dir, 'phone-settings')), 'Test Phone', {
    call: (device, method, params) => phoneNode.node.copyCall(device, method, params),
  });
  const stop = () => Promise.all([pcNode.node.stop(), phoneNode.node.stop()]);
  /** The PC learns where the phone is, as at home. */
  const meet = async (phoneId: string): Promise<void> => {
    const port = await phoneNode.node.start();
    pcNode.list.addAddress(phoneId, `127.0.0.1:${port}`);
    await pcNode.node.start();
    await until(() => pcNode.node.connected(phoneId), 'the channel');
  };
  return { pcNode, phoneNode, pc, phone, stop, meet };
}

const copyTo = async (pc: ReturnType<typeof copyDevice>, device: string) => {
  const sent = await pc.host.page.send(device, 'Test Phone', await pc.host.page.stock());
  return sent.sent ? sent.outcome : sent;
};

export default async () => {
  await describe('settings copy over the device channel', async () => {
    await it('from keyring to keyring; the nodes write down only that it happened', async () => {
      await inFolder(async (dir) => {
        const { dirs, phoneId } = await twoDevices(dir);
        const { pc, phone, pcNode, phoneNode, stop, meet } = nodesOn(dir, dirs);
        try {
          await meet(phoneId);
          expect(await copyTo(pc, phoneId)).toStrictEqual({ state: 'copied', missing: [] });
          expect(phone.ring.get('elbic')).toBe(key('elbic'));
          expect(phone.settings().speech).toStrictEqual(SPOKEN.speech);
          const logs = [...pcNode.log, ...phoneNode.log].join('\n');
          expect(logs).toContain('copy.take');
          expect(logs).not.toContain('synthetic-key');
          expect(logs).not.toContain('Anna');

          // The right is read for each request.
          denyRights(phoneNode.list, phoneNode.list.list()[0]!.id, ['start']);
          const refused = await copyTo(pc, phoneId);
          expect('message' in refused && refused.message).toContain('may not start sessions on Test Phone');
        } finally {
          await stop();
        }
      });
    });

    await it('goes through a relay as well', async () => {
      await withRelay(async ({ line, dir }) => {
        const { dirs, desktop, phone, phoneId, desktopId } = await twoDevices(dir);
        expect((await desktop.setUpRelay(line('pc'))).ok).toBe(true);
        expect((await phone.setUpRelay(line('phone'))).ok).toBe(true);
        desktop.setInternet(phoneId, true);
        phone.setInternet(desktopId, true);
        // Once at home, where they agree on a room.
        const home = nodesOn(dir, dirs);
        try {
          await home.meet(phoneId);
          await until(() => hasRoom(dirs.desktop, phoneId) && hasRoom(dirs.phone, desktopId), 'a room');
        } finally {
          await home.stop();
        }
        const away = nodesOn(dir, dirs);
        try {
          await Promise.all([away.pcNode.node.start(), away.phoneNode.node.start()]);
          await until(() => away.pcNode.node.connected(phoneId), 'a channel over the relay', 20_000);
          expect(away.pcNode.node.presence()[0]?.relayed).toBe(true);
          // Both dialled at once: one of the two channels is dropped in the first moment, with what is on its way.
          await pause(500);
          await until(() => away.pcNode.node.connected(phoneId), 'the channel that stays');
          expect(await copyTo(away.pc, phoneId)).toStrictEqual({ state: 'copied', missing: [] });
          expect(away.phone.ring.get('elbic')).toBe(key('elbic'));
        } finally {
          await away.stop();
        }
      });
    });
  });

  await describe('settings copy through lotsman listen', async () => {
    /** `listen`'s end: a host link with the node's desk, for a caller of this kind. */
    async function listenHost(desk: DeviceDesk, principal: Principal = { kind: 'person' }) {
      const service = new SessionService();
      const server = await listenLink((link) =>
        serveHostLink(link, {
          service,
          optionsFor: () => {
            throw new Error('no session here');
          },
          devices: () => desk,
          principal: () => principal,
        }),
      );
      const caller = new LinkCaller(await connectLink(server.address));
      return { caller, linked: linkedDevices(caller), close: () => server.close() };
    }

    const desk = (over: Partial<DeviceDesk>): DeviceDesk => ({
      peers: () => [],
      listSessions: () => Promise.resolve([]),
      readSession: () => Promise.reject(new Error('none')),
      answer: () => Promise.resolve(''),
      ...over,
    });

    await it('the window answers with its keyring while listen holds the node', async () => {
      await inFolder(async (dir) => {
        const devices = await twoDevices(dir);
        const relay = copyRelay('Test Phone', 2000);
        const pcNode = nodeIn(devices.dirs.desktop, 'Test Desktop', undefined, undefined, (r) =>
          pc.host.receive(r),
        );
        const phoneNode = nodeIn(devices.dirs.phone, 'Test Phone', undefined, undefined, (r) =>
          relay.receive(r),
        );
        const pc: ReturnType<typeof copyDevice> = copyDevice(folder(join(dir, 'pc')), 'Test Desktop', {
          settings: SPOKEN,
          keys: { elbic: key('elbic') },
          call: (device, method, params) => pcNode.node.copyCall(device, method, params),
        });
        const host = await listenHost(
          desk({
            copyRelay: relay,
            copyCall: (d, method, params) => phoneNode.node.copyCall(d, method, params),
          }),
        );
        const phone = copyDevice(folder(join(dir, 'phone-window')), 'Test Phone', {
          call: host.linked.copyCall,
        });
        try {
          const port = await phoneNode.node.start();
          pcNode.list.addAddress(devices.phoneId, `127.0.0.1:${port}`);
          await pcNode.node.start();
          await until(() => pcNode.node.connected(devices.phoneId), 'the channel');
          // No window yet.
          const nobody = await copyTo(pc, devices.phoneId);
          expect('message' in nobody && nobody.message).toMatch(/^No Lotsman window is open on Test Phone/);
          await host.linked.takeCopies((request) => phone.host.receive(request));
          expect(await copyTo(pc, devices.phoneId)).toStrictEqual({ state: 'copied', missing: [] });
          expect(phone.ring.get('elbic')).toBe(key('elbic'));
          // The other way: the PC's no arrives as its sentence.
          const back = await phone.host.page.send(devices.desktopId, 'Test Desktop', {
            settings: {},
            servers: [],
            keys: [],
          });
          expect(!back.sent && back.message).toContain('nothing in it that would change Test Desktop');
        } finally {
          await host.close();
          await Promise.all([pcNode.node.stop(), phoneNode.node.stop()]);
        }
      });
    });

    await it('refuses a device and an agent as the caller', async () => {
      const calls: string[] = [];
      const callers: Principal[] = [
        { kind: 'device', id: 'dev_x', rights: ['view', 'start', 'grant'] },
        { kind: 'agent', device: 'dev_x', session: 's', rights: ['view', 'start', 'grant'] },
        { kind: 'session', id: 's' },
      ];
      for (const principal of callers) {
        const relay = copyRelay('Test Phone', 50);
        const copyCall = (): Promise<unknown> => Promise.resolve(calls.push('called'));
        const host = await listenHost(desk({ copyRelay: relay, copyCall }), principal);
        const refused = async (op: string, args: Record<string, unknown>): Promise<string> =>
          host.caller.call(op, args).then(
            () => 'let in',
            (error: Error) => error.message,
          );
        const no = 'only a window of this machine copies settings';
        expect(await refused('devices.copies', {})).toBe(no);
        expect(await refused('devices.copy-call', { device: 'd', method: 'copy.offer', params: {} })).toBe(
          no,
        );
        expect(await refused('devices.copy-answer', { key: 'o1', reply: { value: {} } })).toBe(no);
        await host.close();
      }
      expect(calls).toStrictEqual([]);
    });
  });
};
