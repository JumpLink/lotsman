/**
 * Paired devices (ADR 0030): rights are off after pairing, only `allow` adds one, `revoke` keeps the
 * entry, and the two files are private. Synthetic devices and temp paths only.
 */

import { describe, expect, it } from '@gjsify/unit';

import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { DeviceList } from '@gjsify/peer';
import {
  allowRights,
  denyRights,
  findDevice,
  mayAnswer,
  parseDeviceList,
  DEVICE_RIGHTS,
  parseRights,
  renameDevice,
  serializeDeviceList,
} from '@lotsman/core';

import { deviceIdentity, devicePaths, readDevices, writeDevices } from '../../../src/core/devices-state.ts';

function sample(): DeviceList {
  const list = new DeviceList();
  list.add({ id: 'aaaa1111', name: 'Test Laptop', fingerprint: 'f1'.repeat(32), publicKey: 'pk1' });
  list.add({ id: 'aaaa2222', name: 'Test Server', fingerprint: 'f2'.repeat(32), publicKey: 'pk2' });
  return list;
}

export default async () => {
  await describe('device rights', async () => {
    await it('pairing grants none', async () => {
      expect(sample().get('aaaa1111')!.rights.length).toBe(0);
    });

    await it('allow adds, keeps what is there, and deny removes only what is named', async () => {
      const list = sample();
      allowRights(list, 'aaaa1111', ['view']);
      allowRights(list, 'aaaa1111', ['reply', 'view']);
      expect(list.get('aaaa1111')!.rights.join(',')).toBe('view,reply');
      denyRights(list, 'aaaa1111', ['view']);
      expect(list.get('aaaa1111')!.rights.join(',')).toBe('reply');
      expect(list.get('aaaa2222')!.rights.length).toBe(0);
    });

    await it('parses names, commas and all; reports unknown ones', async () => {
      expect(parseRights(['grant,view']).rights.join(',')).toBe('view,grant');
      expect(parseRights(['all']).rights.length).toBe(6);
      // Taking a session away is its own right, after the others (ADR 0040).
      expect(parseRights(['move,view']).rights.join(',')).toBe('view,move');
      expect(DEVICE_RIGHTS[DEVICE_RIGHTS.length - 1]).toBe('move');
      expect(parseRights(['view', 'fly']).unknown.join(',')).toBe('fly');
    });

    await it('a permission answer needs grant, a reply needs reply, a revoked device carries nothing', async () => {
      const list = sample();
      allowRights(list, 'aaaa1111', ['reply']);
      expect(mayAnswer(list.get('aaaa1111')!, 'reply')).toBe(true);
      expect(mayAnswer(list.get('aaaa1111')!, 'permission')).toBe(false);
      allowRights(list, 'aaaa1111', ['grant']);
      expect(mayAnswer(list.get('aaaa1111')!, 'permission')).toBe(true);
      list.revoke('aaaa1111');
      expect(mayAnswer(list.get('aaaa1111')!, 'reply')).toBe(false);
    });
  });

  await describe('device lookup and rename', async () => {
    await it('finds by id, unique prefix and name; refuses an ambiguous prefix', async () => {
      const list = sample();
      expect(findDevice(list, 'aaaa2222').ok).toBe(true);
      expect(findDevice(list, 'test server').ok).toBe(true);
      const ambiguous = findDevice(list, 'aaaa');
      expect(!ambiguous.ok && ambiguous.reason).toBe('ambiguous');
      const none = findDevice(list, 'zzzz');
      expect(!none.ok && none.reason).toBe('none');
    });

    await it('renames one device and rejects an empty name', async () => {
      const { list, device } = renameDevice(sample(), 'aaaa1111', ' Desk ');
      expect(device.name).toBe('Desk');
      expect(list.get('aaaa1111')!.name).toBe('Desk');
      expect(list.get('aaaa2222')!.name).toBe('Test Server');
      let threw = false;
      try {
        renameDevice(sample(), 'aaaa1111', '  ');
      } catch {
        threw = true;
      }
      expect(threw).toBe(true);
    });

    await it('a revoked entry stays in the list', async () => {
      const list = sample();
      list.revoke('aaaa1111');
      const again = parseDeviceList(serializeDeviceList(list)).list;
      expect(again.get('aaaa1111')!.revokedAt === undefined).toBe(false);
      expect(again.list().length).toBe(2);
    });

    await it('reads a corrupt file as empty and says so', async () => {
      const parsed = parseDeviceList('{not json');
      expect(parsed.list.list().length).toBe(0);
      expect(parsed.problem === undefined).toBe(false);
    });
  });

  await describe('device files', async () => {
    await it('identity and list are 0600 in a 0700 directory', async () => {
      const root = mkdtempSync(join(tmpdir(), 'lotsman-devices-'));
      try {
        const paths = devicePaths(join(root, 'state'));
        const identity = deviceIdentity(paths);
        expect(identity.deviceId.length > 0).toBe(true);
        writeDevices(paths, sample());
        expect(statSync(paths.dir).mode & 0o777).toBe(0o700);
        expect(statSync(paths.identityFile).mode & 0o777).toBe(0o600);
        expect(statSync(paths.devicesFile).mode & 0o777).toBe(0o600);
        expect(readDevices(paths).list().length).toBe(2);
        expect(deviceIdentity(paths).deviceId).toBe(identity.deviceId);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });

    await it('a missing list is empty and a broken one is reported', async () => {
      const root = mkdtempSync(join(tmpdir(), 'lotsman-devices-'));
      try {
        const paths = devicePaths(root);
        expect(readDevices(paths).list().length).toBe(0);
        writeDevices(paths, new DeviceList());
        writeFileSync(paths.devicesFile, '{broken');
        let problem = '';
        readDevices(paths, (p) => (problem = p));
        expect(problem.length > 0).toBe(true);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  });
};
