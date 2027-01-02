/** Two paired devices with folders of their own, and a relay between them: loopback only, synthetic, no beacon. */

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { DeviceList } from '@gjsify/peer';
import { RelayServer, RelayStore } from '@gjsify/peer/relay';
import {
  DeviceManager,
  DeviceNode,
  type DeviceNodeOptions,
  type FrameLink,
  type SessionSource,
} from '@lotsman/core';

import { devicePaths, deviceStore } from '../../src/core/devices-state.ts';

export const until = async (done: () => boolean, what: string, ms = 10_000): Promise<void> => {
  const end = Date.now() + ms;
  while (!done()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};

export const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** A relay and a folder that go away after `body`. `line` is what `gjsify-relay add` prints. */
export async function withRelay(
  body: (relay: { store: RelayStore; line: (name: string) => string; dir: string }) => Promise<void>,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'lotsman-relay-'));
  const store = new RelayStore(join(dir, 'relay'));
  const server = new RelayServer({ store, reloadMs: 50 });
  const port = await server.listen(0, '127.0.0.1');
  try {
    await body({ store, dir, line: (name) => `ws://127.0.0.1:${port}#${store.addCode(name).code}` });
  } finally {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

export function managerIn(dir: string, name: string): DeviceManager {
  return new DeviceManager({
    store: deviceStore(devicePaths(dir)),
    name: () => name,
    addresses: (port) => [`127.0.0.1:${port}`],
  });
}

/** Two paired devices with files of their own, as two people's `lotsman` would have them. */
export async function twoDevices(dir: string) {
  const dirs = { desktop: join(dir, 'desktop'), phone: join(dir, 'phone') };
  const desktop = managerIn(dirs.desktop, 'Test Desktop');
  const phone = managerIn(dirs.phone, 'Test Phone');
  const offer = await desktop.offerPairing();
  if ('ok' in offer) throw new Error(offer.message);
  const paired = await phone.pairWith(offer.uri);
  if (!paired.ok) throw new Error(paired.message);
  await offer.done;
  return {
    dirs,
    desktop,
    phone,
    phoneId: desktop.list().devices[0]!.id,
    desktopId: phone.list().devices[0]!.id,
  };
}

export const FAST = { link: { baseDelayMs: 40, maxDelayMs: 200, staggerMs: 20 }, syncMs: 50 };

/** Away from home: nobody knows where the others are. */
export function forgetAddresses(list: DeviceList): void {
  const known = list.list().flatMap(({ id, addresses }) => addresses.map((address) => ({ id, address })));
  for (const { id, address } of known) list.removeAddress(id, address);
}

/** A node on the files of `dir`, without a beacon. `refresh` is what the app does every few seconds. */
export function nodeIn(
  dir: string,
  name: string,
  tunnels?: (id: string, link: FrameLink) => void,
  sessions?: SessionSource,
  copies?: DeviceNodeOptions['copies'],
) {
  const store = deviceStore(devicePaths(dir));
  const { list } = store.read();
  forgetAddresses(list);
  const log: string[] = [];
  const node = new DeviceNode({
    identity: store.identity(),
    devices: list,
    name,
    questions: { read: () => [], write: () => undefined },
    answer: () => Promise.reject(new Error('nobody asks here')),
    host: '127.0.0.1',
    beacon: false,
    relay: {
      access: () => store.relay!.read().access,
      roomsFile: devicePaths(dir).relayRoomsFile,
      delayMs: 100,
    },
    ...(tunnels ? { tunnels } : {}),
    ...(sessions ? { sessions } : {}),
    ...(copies ? { copies } : {}),
    log: (line) => log.push(line),
    ...FAST,
  });
  return {
    node,
    list,
    log,
    refresh: () => {
      const fresh = store.read().list;
      forgetAddresses(fresh);
      node.refreshDevices(fresh);
    },
  };
}

/** Whether the device of `dir` knows all it needs to meet `id` at a relay. */
export function hasRoom(dir: string, id: string): boolean {
  const { rooms } = JSON.parse(readFileSync(devicePaths(dir).relayRoomsFile, 'utf8')) as {
    rooms: Record<string, { fingerprint?: string }>;
  };
  return rooms[id]?.fingerprint !== undefined;
}
