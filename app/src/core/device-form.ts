/**
 * The form of the machine Lotsman runs on (`DeviceForm`), read from files, so that it is the same answer in
 * the window, in `lotsman listen` and on a server without D-Bus. The order is systemd-hostnamed's: what the
 * machine's owner wrote, then what the firmware says.
 */

import { lstatSync, readFileSync } from 'node:fs';

import type { DeviceForm } from '@lotsman/core';

/** The words of `CHASSIS=` in machine-info(5) and of a device tree's `chassis-type`. */
const WORDS: Readonly<Record<string, DeviceForm>> = {
  desktop: 'desktop',
  laptop: 'laptop',
  convertible: 'laptop',
  handset: 'phone',
  tablet: 'tablet',
  server: 'server',
};

/** SMBIOS 7.4.1, the numbers that say something; "other" (1) is what a virtual machine has. */
const SMBIOS: Readonly<Record<number, DeviceForm>> = {
  ...Object.fromEntries([3, 4, 6, 7, 13, 35, 36].map((type) => [type, 'desktop'])),
  ...Object.fromEntries([8, 9, 10, 14, 31, 32].map((type) => [type, 'laptop'])),
  ...Object.fromEntries([17, 23, 28, 29].map((type) => [type, 'server'])),
  11: 'phone',
  30: 'tablet',
};

export interface FormFacts {
  readonly platform: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** A file's text, `null` when it cannot be read. */
  readonly read: (path: string) => string | null;
  /** Whether a path is there; a link counts, wherever it leads. */
  readonly exists: (path: string) => boolean;
}

export function deviceFormOf({ platform, env, read, exists }: FormFacts): DeviceForm {
  // Neither says it in a file. Most are laptops or desktops, and this is the shape both share a word for.
  if (platform !== 'linux') return 'desktop';
  for (const path of ['/etc/machine-info', '/run/host/etc/machine-info']) {
    const said = /^CHASSIS=["']?([a-z]+)/m.exec(read(path) ?? '')?.[1];
    if (said !== undefined && Object.hasOwn(WORDS, said)) return WORDS[said]!;
  }
  const tree = (read('/proc/device-tree/chassis-type') ?? '').replaceAll('\0', '').trim();
  if (Object.hasOwn(WORDS, tree)) return WORDS[tree]!;
  const form = SMBIOS[Number.parseInt(read('/sys/class/dmi/id/chassis_type') ?? '', 10)];
  if (form !== undefined && form !== 'desktop') return form;
  // A case of a desktop or a virtual machine: a server when nobody can sit down at it. `default.target` does
  // not tell, Debian's leads to the graphical one on a server too.
  const graphical =
    Boolean(env['WAYLAND_DISPLAY'] || env['DISPLAY']) ||
    exists('/etc/systemd/system/display-manager.service') ||
    exists('/run/host/etc/systemd/system/display-manager.service');
  return graphical ? 'desktop' : 'server';
}

let known: DeviceForm | null = null;

/** This machine's form. It does not change while Lotsman runs. */
export function deviceForm(): DeviceForm {
  known ??= deviceFormOf({
    platform: process.platform,
    env: process.env,
    read: (path) => {
      try {
        return readFileSync(path, 'utf8');
      } catch {
        return null;
      }
    },
    exists: (path) => {
      try {
        lstatSync(path);
        return true;
      } catch {
        return false;
      }
    },
  });
  return known;
}
