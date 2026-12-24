import { describe, expect, it } from '@gjsify/unit';

import { DeviceList, generateIdentity } from '@gjsify/peer';
import { BeaconTargets, SIGHTING_FRESH_MS, SoughtDevices } from '@lotsman/core';

/** Two paired devices and one that was revoked. */
function paired() {
  const list = new DeviceList();
  const [near, far, gone] = ['Synthetic near', 'Synthetic far', 'Synthetic gone'].map((name) => {
    const { deviceId, fingerprint } = generateIdentity();
    list.add({ id: deviceId, name, fingerprint, publicKey: 'synthetic' });
    return deviceId;
  });
  list.revoke(gone!);
  return { list, near: near!, far: far! };
}

export default async () => {
  await describe('where a beacon goes', async () => {
    await it('is worked out again only when an address of this machine changed', async () => {
      let tables: string | null = 'home';
      let found = ['192.0.2.255'];
      let asked = 0;
      const targets = new BeaconTargets(
        () => tables,
        () => (asked++, found),
      );
      targets.now();
      expect(targets.now()).toStrictEqual(['192.0.2.255']);
      expect(asked).toBe(1);
      tables = 'elsewhere';
      found = ['198.51.100.255'];
      expect(targets.now()).toStrictEqual(['198.51.100.255']);
      expect(asked).toBe(2);
    });

    await it('leaves out what `ip` says behind the name of an interface', async () => {
      const targets = new BeaconTargets(
        () => 'same',
        () => ['192.0.2.255', 'ff02::1%eth0@if4', 'ff02::1%eth0.7@eth0', 'ff02::1%wlan0'],
      );
      expect(targets.now()).toStrictEqual(['192.0.2.255', 'ff02::1%eth0', 'ff02::1%eth0.7', 'ff02::1%wlan0']);
    });

    await it('is worked out every time where the system does not tell, and while there is nowhere', async () => {
      let asked = 0;
      const untold = new BeaconTargets(
        () => null,
        () => (asked++, ['192.0.2.255']),
      );
      untold.now();
      untold.now();
      expect(asked).toBe(2);
      let found: string[] = [];
      const nowhere = new BeaconTargets(
        () => 'same',
        () => found,
      );
      expect(nowhere.now()).toStrictEqual([]);
      found = ['192.0.2.255'];
      expect(nowhere.now()).toStrictEqual(['192.0.2.255']);
    });
  });

  await describe('whose beacons are checked', async () => {
    await it('those of devices that are not connected, always', async () => {
      const { list, near, far } = paired();
      const connected = new Set<string>();
      const sought = new SoughtDevices(
        list,
        (id) => connected.has(id),
        () => 0,
      );
      const ids = () => sought.list().map(({ id }) => id);
      expect(ids().sort()).toStrictEqual([near, far].sort());
      sought.heard(near);
      expect(ids().length).toBe(2);
      connected.add(near);
      expect(ids()).toStrictEqual([far]);
      // The channel broke: the next beacon counts at once.
      connected.delete(near);
      expect(ids().length).toBe(2);
    });

    await it('those of a connected one now and then, so that its address stays known', async () => {
      const { list, near } = paired();
      let now = 1_000_000;
      const sought = new SoughtDevices(
        list,
        (id) => id === near,
        () => now,
      );
      const checked = () => sought.list().some(({ id }) => id === near);
      expect(checked()).toBe(true);
      sought.heard(near);
      now += SIGHTING_FRESH_MS - 1;
      expect(checked()).toBe(false);
      now += 1;
      expect(checked()).toBe(true);
    });
  });
};
