/**
 * `DeviceManager` (ADR 0030, plan 2.8): the one core under `lotsman devices` and Preferences → Devices.
 * Synthetic devices, temp directories, two real endpoints on loopback for the pairing.
 */

import { describe, expect, it } from '@gjsify/unit';

import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { DeviceList } from '@gjsify/peer';
import { DeviceManager, deviceStatus, type DeviceView } from '@lotsman/core';

import {
  deviceStore,
  devicePaths,
  readDevices,
  readNodePort,
  readPresence,
  writeDevices,
  presenceWriter,
  writePresence,
} from '../../../src/core/devices-state.ts';

function withState<T>(body: (root: string) => Promise<T> | T): Promise<T> {
  const root = mkdtempSync(join(tmpdir(), 'lotsman-manager-'));
  return Promise.resolve(body(root)).finally(() => rmSync(root, { recursive: true, force: true }));
}

function seeded(root: string): DeviceManager {
  const paths = devicePaths(root);
  const list = new DeviceList();
  list.add({ id: 'aaaa1111', name: 'Test Phone', fingerprint: 'f1'.repeat(32), publicKey: 'pk1' });
  list.add({ id: 'bbbb2222', name: 'Test Laptop', fingerprint: 'f2'.repeat(32), publicKey: 'pk2' });
  writeDevices(paths, list);
  return new DeviceManager({ store: deviceStore(paths), name: () => 'Test Host' });
}

const view = (patch: Partial<DeviceView>): DeviceView => ({
  id: 'x',
  name: 'x',
  rights: [],
  revoked: false,
  connected: false,
  lastSeen: null,
  internet: false,
  relayed: false,
  internetState: null,
  ...patch,
});

export default async () => {
  await describe('device manager', async () => {
    await it('lists devices with no rights after pairing', async () => {
      await withState((root) => {
        const { devices } = seeded(root).list();
        expect(devices.length).toBe(2);
        expect(devices[0]!.rights.length).toBe(0);
        expect(devices[0]!.connected).toBe(false);
      });
    });

    await it('turns one right on and off, by id, prefix or name', async () => {
      await withState((root) => {
        const manager = seeded(root);
        const on = manager.setRight('aaaa', 'view', true);
        expect(on.ok).toBe(true);
        manager.setRight('test laptop', 'grant', true);
        const { devices } = manager.list();
        expect(devices[0]!.rights.join(',')).toBe('view');
        expect(devices[1]!.rights.join(',')).toBe('grant');
        manager.setRight('aaaa1111', 'view', false);
        expect(manager.list().devices[0]!.rights.length).toBe(0);
      });
    });

    await it('allow and deny take names as the CLI types them; an unknown right changes nothing', async () => {
      await withState((root) => {
        const manager = seeded(root);
        expect(manager.allow('aaaa1111', ['view,reply']).ok).toBe(true);
        expect(manager.deny('aaaa1111', ['view']).ok).toBe(true);
        expect(manager.list().devices[0]!.rights.join(',')).toBe('reply');
        const bad = manager.allow('aaaa1111', ['fly']);
        expect(bad.ok).toBe(false);
        expect(manager.list().devices[0]!.rights.join(',')).toBe('reply');
      });
    });

    await it('renames, refuses an empty name, and says when a name matches nothing', async () => {
      await withState((root) => {
        const manager = seeded(root);
        const done = manager.rename('aaaa1111', '  Pascal’s phone ');
        expect(done.ok && done.device.name).toBe('Pascal’s phone');
        expect(manager.rename('aaaa1111', '   ').ok).toBe(false);
        const none = manager.rename('nope', 'x');
        expect(none.ok).toBe(false);
        expect(!none.ok && none.message.includes('nope')).toBe(true);
      });
    });

    await it('revoke keeps the entry, turns nothing back on, and allow refuses a revoked device', async () => {
      await withState((root) => {
        const manager = seeded(root);
        manager.allow('aaaa1111', ['all']);
        const revoked = manager.revoke('aaaa1111');
        expect(revoked.ok && revoked.device.revoked).toBe(true);
        const { devices } = manager.list();
        expect(devices.length).toBe(2);
        expect(devices[0]!.revoked).toBe(true);
        expect(manager.allow('aaaa1111', ['view']).ok).toBe(false);
      });
    });

    await it('refuses to change a list it could not read, and leaves the file alone', async () => {
      await withState((root) => {
        const manager = seeded(root);
        const paths = devicePaths(root);
        writeFileSync(paths.devicesFile, '{broken');
        const result = manager.revoke('aaaa1111');
        expect(result.ok).toBe(false);
        expect(manager.list().problem !== undefined).toBe(true);
        expect(readDevices(paths).list().length).toBe(0);
        const again = manager.allow('aaaa1111', ['view']);
        expect(again.ok).toBe(false);
      });
    });

    await it('says connected from the presence file while it is fresh, and last seen after', async () => {
      await withState((root) => {
        const manager = seeded(root);
        const paths = devicePaths(root);
        writePresence(paths, [
          { id: 'aaaa1111', connected: true, lastSeen: 1_700_000_000_000 },
          { id: 'bbbb2222', connected: false, lastSeen: null },
        ]);
        let first = manager.list().devices[0]!;
        expect(first.connected).toBe(true);
        expect(first.lastSeen).toBe(1_700_000_000_000);
        expect(deviceStatus(first)).toBe('Connected now');
        // A node that is gone: stale file, nobody connected, the last sighting stays.
        const stale = readPresence(paths, () => Date.now() + 60_000);
        expect(stale[0]!.connected).toBe(false);
        expect(stale[0]!.lastSeen).toBe(1_700_000_000_000);
        // A later node that knows nothing keeps the earlier sighting.
        writePresence(paths, [{ id: 'aaaa1111', connected: false, lastSeen: null }]);
        first = manager.list().devices[0]!;
        expect(first.lastSeen).toBe(1_700_000_000_000);
      });
    });

    await it('writes the presence file when something changed, and else only to keep it fresh', async () => {
      await withState((root) => {
        const paths = devicePaths(root);
        let now = Date.now();
        const say = presenceWriter(paths, () => now);
        const written = () => statSync(paths.presenceFile).ino;
        const entry = { id: 'aaaa1111', connected: true, lastSeen: 1_700_000_000_000 };
        say([entry]);
        const first = written();
        now += 3_000;
        say([{ ...entry, lastSeen: 1_700_000_003_000 }]);
        expect(written()).toBe(first);
        say([{ ...entry, connected: false }]);
        expect(readPresence(paths)[0]!.connected).toBe(false);
        const second = written();
        now += 9_000;
        say([{ ...entry, connected: false }]);
        expect(written()).not.toBe(second);
      });
    });

    await it('describes a device in one line', async () => {
      expect(deviceStatus(view({ revoked: true, connected: true }))).toBe('Locked out');
      expect(deviceStatus(view({}))).toBe('Not seen yet');
      expect(deviceStatus(view({ lastSeen: Date.now() })).startsWith('Last seen ')).toBe(true);
    });

    await it('pairs two devices over loopback: all rights, either side lists the other', async () => {
      await withState(async (root) => {
        const shower = new DeviceManager({
          store: deviceStore(devicePaths(join(root, 'a'))),
          name: () => 'Shower',
          addresses: (port) => [`127.0.0.1:${port}`],
        });
        const scanner = new DeviceManager({
          store: deviceStore(devicePaths(join(root, 'b'))),
          name: () => 'Scanner',
        });
        const offer = await shower.offerPairing();
        expect('ok' in offer).toBe(false);
        if ('ok' in offer) return;
        expect(offer.state()).toBe('open');
        expect(offer.uri.length > 20).toBe(true);
        expect(offer.expiresAt.getTime() > Date.now()).toBe(true);
        const bad = await scanner.pairWith('not a code');
        expect(bad.ok).toBe(false);
        const paired = await scanner.pairWith(offer.uri);
        expect(paired.ok).toBe(true);
        const finished = await offer.done;
        expect(finished.device?.name).toBe('Scanner');
        expect(offer.state()).toBe('used');
        expect(shower.list().devices[0]!.name).toBe('Scanner');
        expect(shower.list().devices[0]!.rights.join(',')).toBe('view,reply,grant,start,files,move');
        expect(scanner.list().devices[0]!.name).toBe('Shower');
        expect(scanner.list().devices[0]!.rights.join(',')).toBe('view,reply,grant,start,files,move');
        expect(
          paired.ok && paired.message.includes('with rights view, reply, grant, start, files, move'),
        ).toBe(true);
        const denied = scanner.deny(scanner.list().devices[0]!.id, ['start']);
        expect(denied.ok && denied.device.rights.join(',')).toBe('view,reply,grant,files,move');
        // The code is single-use.
        const again = await scanner.pairWith(offer.uri);
        expect(again.ok).toBe(false);
      });
    });

    await it('keeps the address of the node, not of the pairing, when the code names both', async () => {
      await withState(async (root) => {
        const paths = devicePaths(join(root, 'a'));
        const shower = new DeviceManager({
          store: deviceStore(paths),
          name: () => 'Shower',
          addresses: (port) => [`127.0.0.1:${port}`, `192.0.2.7:${port}`],
        });
        const store = deviceStore(devicePaths(join(root, 'b')));
        const scanner = new DeviceManager({ store, name: () => 'Scanner' });
        writePresence(paths, [], 47700);
        const offer = await shower.offerPairing({ hosts: ['localhost', 'server.example'] });
        if ('ok' in offer) throw new Error(offer.message);
        expect((await scanner.pairWith(offer.uri)).ok).toBe(true);
        await offer.done;
        // Neither the port of the pairing, closed by now, nor "this machine", which is another one there.
        expect(store.read().list.list()[0]!.addresses).toStrictEqual([
          'server.example:47700',
          '192.0.2.7:47700',
        ]);
      });
    });

    await it('takes an address by hand, with a port, and keeps the ones it has', async () => {
      await withState((root) => {
        const manager = seeded(root);
        expect(manager.addAddress('Test Laptop', 'server.example:47700').ok).toBe(true);
        expect(manager.addAddress('bbbb2222', '192.0.2.7:47700').ok).toBe(true);
        for (const bad of ['server.example', 'server.example:0', 'server.example:70000', 'a b:1', ''])
          expect(manager.addAddress('bbbb2222', bad).ok).toBe(false);
        const { addresses, rights } = readDevices(devicePaths(root)).get('bbbb2222')!;
        expect(addresses).toStrictEqual(['server.example:47700', '192.0.2.7:47700']);
        expect(rights.length).toBe(0);
      });
    });

    await it('names no node that is gone, and refuses an address with a port', async () => {
      await withState(async (root) => {
        const paths = devicePaths(root);
        writePresence(paths, [], 47700);
        expect(readNodePort(paths)).toBe(47700);
        expect(readNodePort(paths, () => Date.now() + 60_000)).toBe(null);
        const manager = new DeviceManager({ store: deviceStore(paths), name: () => 'Shower' });
        const offer = await manager.offerPairing({ hosts: ['server.example:47700'] });
        expect('ok' in offer && offer.message.includes('server.example:47700')).toBe(true);
      });
    });

    await it('closing an offer ends it without adding anything', async () => {
      await withState(async (root) => {
        const manager = new DeviceManager({
          store: deviceStore(devicePaths(root)),
          name: () => 'Shower',
          addresses: (port) => [`127.0.0.1:${port}`],
        });
        const offer = await manager.offerPairing();
        if ('ok' in offer) throw new Error(offer.message);
        await offer.close();
        expect(offer.state()).toBe('closed');
        expect((await offer.done).device).toBe(null);
        expect(manager.list().devices.length).toBe(0);
      });
    });
  });
};
