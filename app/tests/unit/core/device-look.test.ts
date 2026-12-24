import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from '@gjsify/unit';
import { deviceLookLabel, parseDeviceLook, parseHostInfo } from '@lotsman/core';

import { deviceFormOf } from '../../../src/core/device-form.ts';
import { DeviceLooks } from '../../../src/core/device-looks.ts';

interface Machine {
  readonly platform?: string;
  readonly env?: Record<string, string>;
  readonly files?: Record<string, string>;
}

const formOf = ({ platform = 'linux', env = {}, files = {} }: Machine): string =>
  deviceFormOf({
    platform,
    env,
    read: (path) => files[path] ?? null,
    exists: (path) => Object.hasOwn(files, path),
  });

const DMI = '/sys/class/dmi/id/chassis_type';
const LOGIN = '/etc/systemd/system/display-manager.service';

export default async () => {
  await describe('what a device is', async () => {
    await it('reads the form from the owner, the device tree or the firmware', async () => {
      expect(formOf({ files: { '/etc/machine-info': 'PRETTY_HOSTNAME=x\nCHASSIS="handset"\n' } })).toBe(
        'phone',
      );
      expect(formOf({ files: { '/run/host/etc/machine-info': 'CHASSIS=tablet\n' } })).toBe('tablet');
      expect(formOf({ files: { '/proc/device-tree/chassis-type': 'handset\0' } })).toBe('phone');
      expect(formOf({ files: { [DMI]: '10\n' } })).toBe('laptop');
      expect(formOf({ files: { [DMI]: '31\n' } })).toBe('laptop');
      expect(formOf({ files: { [DMI]: '23\n', [LOGIN]: '' } })).toBe('server');
      // The owner's word counts before the firmware's; one nobody knows does not count at all.
      expect(formOf({ files: { '/etc/machine-info': 'CHASSIS=server\n', [DMI]: '10\n' } })).toBe('server');
      expect(formOf({ files: { '/etc/machine-info': 'CHASSIS=constructor\n', [DMI]: '10\n' } })).toBe(
        'laptop',
      );
    });

    await it('a desktop case or a virtual machine without a login screen is a server', async () => {
      expect(formOf({ files: { [DMI]: '3\n', [LOGIN]: '' } })).toBe('desktop');
      expect(formOf({ files: { [DMI]: '3\n' }, env: { WAYLAND_DISPLAY: 'wayland-0' } })).toBe('desktop');
      expect(formOf({ files: { [DMI]: '3\n' } })).toBe('server');
      expect(formOf({ files: { [DMI]: '1\n' } })).toBe('server');
      expect(formOf({})).toBe('server');
      expect(formOf({ platform: 'darwin' })).toBe('desktop');
      expect(formOf({ platform: 'win32' })).toBe('desktop');
    });

    await it('says it in words, also for what it does not know', async () => {
      expect(deviceLookLabel({ os: 'linux', form: 'phone' })).toBe('Linux phone');
      expect(deviceLookLabel({ os: 'linux', form: 'server' })).toBe('Linux server');
      expect(deviceLookLabel({ os: 'win32', form: 'laptop' })).toBe('Windows laptop');
      expect(deviceLookLabel({ os: 'darwin' })).toBe('macOS computer');
      expect(deviceLookLabel({ os: 'constructor' })).toBe('constructor computer');
    });

    await it('takes another device at its word only where it makes sense', async () => {
      expect(parseDeviceLook({ os: 'linux', form: 'phone', more: 1 })).toStrictEqual({
        os: 'linux',
        form: 'phone',
      });
      expect(parseDeviceLook({ os: 'linux', form: 'toaster' })).toStrictEqual({ os: 'linux' });
      expect(parseDeviceLook({ os: '<b>x</b>' })).toBe(null);
      expect(parseDeviceLook('linux')).toBe(null);
      const info = { os: 'linux', arch: 'x64', home: '/home/me', agents: [] };
      expect(parseHostInfo(info)?.form).toBe(undefined);
      expect(parseHostInfo({ ...info, form: 'server' })?.form).toBe('server');
      expect(parseHostInfo({ ...info, form: 7 })?.form).toBe(undefined);
    });

    await it('is kept for a device that is away, over a restart', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'lotsman-looks-'));
      try {
        const looks = new DeviceLooks(join(dir, 'devices'));
        expect(looks.get('dev_a')).toBe(undefined);
        expect(looks.set('dev_a', { os: 'linux', form: 'phone' })).toBe(true);
        expect(looks.set('dev_a', { os: 'linux', form: 'phone' })).toBe(false);
        expect(looks.set('dev_b', { os: 'not an os' })).toBe(false);
        const file = join(dir, 'devices', 'looks.json');
        expect(statSync(file).mode & 0o777).toBe(0o600);
        expect(JSON.parse(readFileSync(file, 'utf8'))).toStrictEqual({
          dev_a: { os: 'linux', form: 'phone' },
        });
        expect(new DeviceLooks(join(dir, 'devices')).get('dev_a')).toStrictEqual({
          os: 'linux',
          form: 'phone',
        });
        writeFileSync(file, 'not json');
        expect(new DeviceLooks(join(dir, 'devices')).get('dev_a')).toBe(undefined);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });
};
