/**
 * What kind of machine a paired device is, for its picture and its line of text. A device says it about
 * itself in `info`; it is shown and decides nothing.
 */

import { _, fmt } from './i18n.ts';

export const DEVICE_FORMS = ['desktop', 'laptop', 'phone', 'tablet', 'server'] as const;
export type DeviceForm = (typeof DEVICE_FORMS)[number];

export interface DeviceLook {
  /** `process.platform` there, e.g. `linux`. */
  readonly os: string;
  /** Absent: a Lotsman that did not say it yet. */
  readonly form?: DeviceForm;
}

export function isDeviceForm(value: unknown): value is DeviceForm {
  return (DEVICE_FORMS as readonly unknown[]).includes(value);
}

/** A look from another device or from a file, checked: `null` for anything that is none. */
export function parseDeviceLook(value: unknown): DeviceLook | null {
  if (!value || typeof value !== 'object') return null;
  const { os, form } = value as Record<string, unknown>;
  if (typeof os !== 'string' || !/^[a-z0-9]{1,16}$/i.test(os)) return null;
  return { os, ...(isDeviceForm(form) ? { form } : {}) };
}

const SYSTEMS: Readonly<Record<string, string>> = {
  linux: 'Linux',
  darwin: 'macOS',
  win32: 'Windows',
  freebsd: 'FreeBSD',
};

/** `Linux phone`, `macOS computer`: what the picture says, for a tooltip, a subtitle and a screen reader. */
export function deviceLookLabel({ os, form }: DeviceLook): string {
  const system = Object.hasOwn(SYSTEMS, os) ? SYSTEMS[os]! : os;
  switch (form) {
    case 'laptop':
      return fmt(_('{system} laptop'), { system });
    case 'phone':
      return fmt(_('{system} phone'), { system });
    case 'tablet':
      return fmt(_('{system} tablet'), { system });
    case 'server':
      return fmt(_('{system} server'), { system });
    default:
      return fmt(_('{system} computer'), { system });
  }
}
