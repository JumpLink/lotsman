/**
 * Paired devices over the internet (ADR 0059): a real relay (`@gjsify/peer/relay`) on loopback, two real nodes,
 * synthetic devices. The way at home is cut by taking the address away.
 */

import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from '@gjsify/unit';

import { DeviceList, RelayError } from '@gjsify/peer';
import { RelayServer, RelayStore } from '@gjsify/peer/relay';
import {
  DEVICE_RIGHTS,
  DeviceManager,
  DeviceNode,
  InternetStates,
  allowRights,
  deviceStatus,
  internetStatus,
  mayMeetOverInternet,
  relayStatus,
  setInternet,
  setUpProblem,
  type FrameLink,
  type InternetView,
} from '@lotsman/core';

import {
  devicePaths,
  deviceStore,
  openDeviceNode,
  readPresence,
  writePresence,
} from '../../../src/core/devices-state.ts';

const until = async (done: () => boolean, what: string, ms = 10_000): Promise<void> => {
  const end = Date.now() + ms;
  while (!done()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** A relay and a folder that go away after `body`. `line` is what `gjsify-relay add` prints. */
async function withRelay(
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

function managerIn(dir: string, name: string): DeviceManager {
  return new DeviceManager({
    store: deviceStore(devicePaths(dir)),
    name: () => name,
    addresses: (port) => [`127.0.0.1:${port}`],
  });
}

/** Two paired devices with files of their own, as two people's `lotsman` would have them. */
async function twoDevices(dir: string) {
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

const FAST = { link: { baseDelayMs: 40, maxDelayMs: 200, staggerMs: 20 }, syncMs: 50 };

/** Away from home: nobody knows where the others are. */
function forgetAddresses(list: DeviceList): void {
  const known = list.list().flatMap(({ id, addresses }) => addresses.map((address) => ({ id, address })));
  for (const { id, address } of known) list.removeAddress(id, address);
}

/** A node on the files of `dir`, without a beacon. `refresh` is what the app does every few seconds. */
function nodeIn(dir: string, name: string, tunnels?: (id: string, link: FrameLink) => void) {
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
function hasRoom(dir: string, id: string): boolean {
  const { rooms } = JSON.parse(readFileSync(devicePaths(dir).relayRoomsFile, 'utf8')) as {
    rooms: Record<string, { fingerprint?: string }>;
  };
  return rooms[id]?.fingerprint !== undefined;
}

const view = (patch: Partial<InternetView>): InternetView => ({
  name: 'Test Phone',
  internet: true,
  connected: false,
  relayed: false,
  internetState: null,
  ...patch,
});

export default async () => {
  await describe('devices over the internet: the switch', async () => {
    await it('is off for a new device, no right, and not part of all rights', async () => {
      const list = new DeviceList();
      list.add({ id: 'aaaa1111', name: 'Test Phone', fingerprint: 'f1'.repeat(32), publicKey: 'pk1' });
      allowRights(list, 'aaaa1111', DEVICE_RIGHTS);
      expect(mayMeetOverInternet(list.get('aaaa1111'))).toBe(false);
      setInternet(list, 'aaaa1111', true);
      expect(mayMeetOverInternet(list.get('aaaa1111'))).toBe(true);
      allowRights(list, 'aaaa1111', ['view']);
      expect(mayMeetOverInternet(list.get('aaaa1111'))).toBe(true);
      list.revoke('aaaa1111');
      expect(mayMeetOverInternet(list.get('aaaa1111'))).toBe(false);
    });

    await it('cannot be turned on for a device that is locked out', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'lotsman-relay-'));
      try {
        const { desktop, phoneId } = await twoDevices(dir);
        expect(desktop.list().devices[0]!.internet).toBe(false);
        expect(desktop.setInternet(phoneId, true).ok).toBe(true);
        expect(desktop.list().devices[0]!.internet).toBe(true);
        desktop.revoke(phoneId);
        expect(desktop.setInternet(phoneId, true).ok).toBe(false);
        expect(desktop.list().devices[0]!.internet).toBe(false);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  await describe('devices over the internet: the relay is set up', async () => {
    await it('with the line it printed, which works once', async () => {
      await withRelay(async ({ line, dir, store }) => {
        const manager = managerIn(join(dir, 'state'), 'Test Desktop');
        expect(manager.relay().relay).toBe(null);
        const invite = line('desktop');
        const done = await manager.setUpRelay(`  ${invite}\n`);
        expect(done.ok).toBe(true);
        expect(store.devices().map(({ name }) => name)).toStrictEqual(['desktop']);
        const { relayFile } = devicePaths(join(dir, 'state'));
        expect(statSync(relayFile).mode & 0o777).toBe(0o600);
        expect(readFileSync(relayFile, 'utf8').includes(invite.split('#')[1]!)).toBe(false);
        expect(manager.relay().relay?.host).toBe(invite.split('#')[0]!.slice('ws://'.length));

        const again = await managerIn(join(dir, 'other'), 'Other').setUpRelay(invite);
        expect(again.ok).toBe(false);
        expect(!again.ok && again.message).toContain('make a new one');

        manager.removeRelay();
        expect(manager.relay().relay).toBe(null);
        expect(existsSync(relayFile)).toBe(false);
      });
    });

    await it('not with something else, and says so', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'lotsman-relay-'));
      try {
        const manager = managerIn(dir, 'Test Desktop');
        for (const text of ['', 'hello', 'https://relay.example.org#abc', 'wss://relay.example.org']) {
          const result = await manager.setUpRelay(text);
          expect(!result.ok && result.message).toContain('not the line from the relay');
        }
        const silent = await manager.setUpRelay('ws://127.0.0.1:1#AAAA');
        expect(!silent.ok && silent.message).toContain('does not answer');
        expect(manager.relay().relay).toBe(null);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    await it('a broken file means no relay, and the devices at home still work', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'lotsman-relay-'));
      try {
        const { dirs } = await twoDevices(dir);
        const paths = devicePaths(dirs.desktop);
        writeFileSync(paths.relayFile, '{broken');
        writeFileSync(paths.relayRoomsFile, '{broken');
        const { relay, problem } = managerIn(dirs.desktop, 'Test Desktop').relay();
        expect(relay).toBe(null);
        expect(problem).toContain('relay.json');
        const log: string[] = [];
        const { node } = openDeviceNode({
          stateDir: dirs.desktop,
          name: 'Test Desktop',
          questions: { read: () => [], write: () => undefined },
          answer: () => Promise.reject(new Error('nobody asks here')),
          onProblem: () => undefined,
          log: (line) => log.push(line),
        });
        expect(log.some((line) => line.startsWith('no relay:'))).toBe(true);
        expect(node.presence().length).toBe(1);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  await describe('devices over the internet: two nodes', async () => {
    await it('meet at home, then over the relay when both allow it, and go back', async () => {
      await withRelay(async ({ line, dir }) => {
        const d = await twoDevices(dir);
        const echo = (_id: string, link: FrameLink) =>
          link.onFrame((frame) => link.send({ ...frame, back: true }));
        await d.desktop.setUpRelay(line('desktop'));
        await d.phone.setUpRelay(line('phone'));
        d.desktop.setInternet(d.phoneId, true);
        const roomKnown = () => hasRoom(d.dirs.phone, d.desktopId) && hasRoom(d.dirs.desktop, d.phoneId);

        // At home once.
        {
          const desktop = nodeIn(d.dirs.desktop, 'Test Desktop');
          const phone = nodeIn(d.dirs.phone, 'Test Phone');
          try {
            phone.list.addAddress(d.desktopId, `127.0.0.1:${await desktop.node.start()}`);
            expect(desktop.node.presence()[0]!.internet).toBe('unmet');
            await phone.node.start();
            await until(() => phone.node.connected(d.desktopId), 'the direct channel');
            expect(phone.node.presence()[0]!.relayed).toBe(undefined);
            // The phone does not allow it yet and gets the secret all the same.
            await until(roomKnown, 'the room');
          } finally {
            await phone.node.stop();
            await desktop.node.stop();
          }
        }

        // Away: new nodes, and nobody knows an address.
        const desk = nodeIn(d.dirs.desktop, 'Test Desktop', echo);
        const away = nodeIn(d.dirs.phone, 'Test Phone');
        try {
          const address = `127.0.0.1:${await desk.node.start()}`;
          await away.node.start();
          await until(() => desk.node.presence()[0]!.internet === 'ready', 'the waiting connection');
          await pause(500);
          // Only one of the two allows it.
          expect(away.node.connected(d.desktopId)).toBe(false);
          d.phone.setInternet(d.desktopId, true);
          away.refresh();
          await until(() => away.node.connected(d.desktopId), 'the channel over the relay');
          expect(away.node.presence()[0]!.relayed).toBe(true);
          expect(away.log.concat(desk.log).some((l) => l.includes('over the relay'))).toBe(true);

          // An open chat goes on when a direct path takes over.
          const back: unknown[] = [];
          const link = away.node.openTunnel(d.desktopId);
          link.onFrame((frame) => back.push(frame['i']));
          link.send({ i: 0 });
          await until(() => back.length === 1, 'the tunnel');
          const home = DeviceList.fromJSON(away.list.toJSON());
          home.addAddress(d.desktopId, address);
          away.node.refreshDevices(home);
          for (let i = 1; i < 100; i++) {
            link.send({ i });
            if (i % 10 === 0) await pause(10);
          }
          await until(() => away.node.presence()[0]!.relayed !== true, 'the direct channel');
          link.send({ i: 100 });
          await until(() => back.length === 101, 'every frame');
          expect(back).toStrictEqual(Array.from({ length: 101 }, (_value, i) => i));
          expect(link.closed).toBe(false);
        } finally {
          await away.node.stop();
          await desk.node.stop();
        }
      });
    });

    await it('part when the switch is turned off, and when the device is locked out', async () => {
      await withRelay(async ({ line, dir }) => {
        const d = await twoDevices(dir);
        const desktop = nodeIn(d.dirs.desktop, 'Test Desktop');
        const phone = nodeIn(d.dirs.phone, 'Test Phone');
        const rooms = () => readFileSync(devicePaths(d.dirs.desktop).relayRoomsFile, 'utf8');
        const connected = () => desktop.node.connected(d.phoneId) && phone.node.connected(d.desktopId);
        try {
          await d.desktop.setUpRelay(line('desktop'));
          await d.phone.setUpRelay(line('phone'));
          d.desktop.setInternet(d.phoneId, true);
          d.phone.setInternet(d.desktopId, true);
          const address = `127.0.0.1:${await desktop.node.start()}`;
          phone.list.addAddress(d.desktopId, address);
          await phone.node.start();
          desktop.refresh();
          phone.refresh();
          await until(connected, 'the direct channel');
          await until(
            () => hasRoom(d.dirs.phone, d.desktopId) && hasRoom(d.dirs.desktop, d.phoneId),
            'the room',
          );
          phone.list.removeAddress(d.desktopId, address);
          // The relay takes over when the direct channel is gone.
          await phone.node.stop();
          const moved = nodeIn(d.dirs.phone, 'Test Phone');
          await moved.node.start();
          try {
            await until(() => moved.node.presence()[0]!.relayed === true, 'the channel over the relay');
            d.desktop.setInternet(d.phoneId, false);
            desktop.refresh();
            await until(() => !moved.node.connected(d.desktopId), 'the end after the switch');
            await pause(500);
            expect(moved.node.connected(d.desktopId)).toBe(false);
            expect(rooms()).toContain(d.phoneId);

            d.desktop.setInternet(d.phoneId, true);
            desktop.refresh();
            await until(() => moved.node.connected(d.desktopId), 'the channel again');
            d.desktop.revoke(d.phoneId);
            desktop.refresh();
            await until(() => !moved.node.connected(d.desktopId), 'the end after locking out');
            expect(rooms().includes(d.phoneId)).toBe(false);
            await pause(500);
            expect(moved.node.connected(d.desktopId)).toBe(false);
          } finally {
            await moved.node.stop();
          }
        } finally {
          await phone.node.stop();
          await desktop.node.stop();
        }
      });
    });
  });

  await describe('devices over the internet: what the person reads', async () => {
    await it('a failure counts while it is repeated, and an absent device is none', async () => {
      let now = 0;
      const states = new InternetStates(() => now);
      expect(states.of('a')).toBe(undefined);
      states.failed('a', new RelayError('unreachable', 'x'));
      now = 1_000_000;
      expect(states.of('a')).toBe('unreachable');
      states.waiting('a');
      expect(states.of('a')).toBe('ready');
      states.failed('a', new RelayError('no-peer', 'x'));
      states.failed('a', new Error('another device'));
      expect(states.of('a')).toBe('ready');
      states.failed('a', new RelayError('denied', 'x'));
      expect(states.of('a')).toBe('denied');
      now += 100_001;
      expect(states.of('a')).toBe('ready');
    });

    await it('each state has a sentence that says what to do', async () => {
      expect(internetStatus(view({}), false)).toContain('set one up');
      expect(internetStatus(view({ internet: false }), true)).toContain('same network only');
      expect(internetStatus(view({ internetState: 'unmet' }), true)).toContain('once');
      expect(internetStatus(view({ internetState: 'ready' }), true)).toContain(
        'Test Phone needs the relay too',
      );
      expect(internetStatus(view({ connected: true, relayed: true }), true)).toContain('now');
      expect(internetStatus(view({ internetState: 'denied' }), true)).toContain('set it up again');
      expect(relayStatus([view({ internet: false })])).toContain('turn on');
      expect(relayStatus([view({ internetState: 'unmet' }), view({ internetState: 'ready' })])).toBe(
        'Working.',
      );
      expect(relayStatus([view({ internetState: 'timeout' })])).toContain('does not answer');
      expect(setUpProblem(new RelayError('denied', 'x'))).toContain('15 minutes');
      const device = { id: 'x', rights: [], revoked: false, lastSeen: null, ...view({ connected: true }) };
      expect(deviceStatus(device)).toBe('Connected now');
      expect(deviceStatus({ ...device, relayed: true })).toBe('Connected now, over the internet');
    });

    await it('a lost device: the other devices and the relay are named', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'lotsman-relay-'));
      try {
        const { desktop, phoneId, dirs } = await twoDevices(dir);
        expect(desktop.lostSteps(phoneId)).toStrictEqual([]);
        const store = deviceStore(devicePaths(dirs.desktop));
        const { list } = store.read();
        list.add({ id: 'bbbb2222', name: 'Test Laptop', fingerprint: 'f2'.repeat(32), publicKey: 'pk2' });
        store.write(list);
        store.relay!.write({ url: 'wss://relay.example.org', key: 'synthetic' });
        const steps = desktop.lostSteps(phoneId);
        expect(steps.length).toBe(2);
        expect(steps[0]).toContain('Test Laptop');
        expect(steps[1]).toContain('relay.example.org');
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    await it('presence carries it to the window, and an old file does not', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'lotsman-relay-'));
      try {
        const paths = devicePaths(dir);
        writePresence(paths, [
          { id: 'aaaa1111', connected: true, lastSeen: 5, relayed: true, internet: 'ready' },
        ]);
        expect(readPresence(paths)[0]).toStrictEqual({
          id: 'aaaa1111',
          connected: true,
          lastSeen: 5,
          relayed: true,
          internet: 'ready',
        });
        const later = readPresence(paths, () => Date.now() + 60_000)[0]!;
        expect(later).toStrictEqual({ id: 'aaaa1111', connected: false, lastSeen: 5 });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });
};
