/**
 * Paired devices: the rights Lotsman puts on top of `@gjsify/peer`'s device list (ADR 0030).
 *
 * Pure: no `gi://`, no file access. A host reads and writes the two files (`devices/identity.json`,
 * `devices/devices.json`) and hands the text in.
 *
 * Rights are opaque strings to the peer package; here they are `view`, `reply`, `grant`, `start`,
 * `files` (receive files from that device, ADR 0036) and `move` (take a session away from this device,
 * ADR 0040).
 * **Pairing grants none**, and nothing in here widens a right as a side effect: only `allowRights`
 * adds one, called by a person on this device for that device. A right says which *kind* of answer a
 * device may carry — it is never a stored permission (guardrail 1).
 */

import { DeviceList, type Device } from '@gjsify/peer';

import { _ } from './i18n.ts';

/** The application id in the pairing MACs and the channel path. */
export const DEVICES_APP_ID = 'eu.jumplink.Lotsman';

/** Every right, in display order. */
export const DEVICE_RIGHTS = ['view', 'reply', 'grant', 'start', 'files', 'move'] as const;
export type DeviceRight = (typeof DEVICE_RIGHTS)[number];

export function isDeviceRight(value: string): value is DeviceRight {
  return (DEVICE_RIGHTS as readonly string[]).includes(value);
}

/** The text of a right, for a label or a sentence. */
export function rightLabel(right: DeviceRight): string {
  switch (right) {
    case 'view':
      return _('View questions');
    case 'reply':
      return _('Answer questions');
    case 'grant':
      return _('Grant permissions');
    case 'start':
      return _('Start sessions');
    case 'files':
      return _('Send files');
    case 'move':
      return _('Take over sessions');
  }
}

/** Split and check a list of right names; `all` stands for every right. Unknown names come back apart. */
export function parseRights(names: readonly string[]): { rights: DeviceRight[]; unknown: string[] } {
  const rights = new Set<DeviceRight>();
  const unknown: string[] = [];
  for (const raw of names.flatMap((name) => name.split(','))) {
    const name = raw.trim().toLowerCase();
    if (name === '') continue;
    if (name === 'all') DEVICE_RIGHTS.forEach((right) => rights.add(right));
    else if (isDeviceRight(name)) rights.add(name);
    else unknown.push(raw.trim());
  }
  return { rights: DEVICE_RIGHTS.filter((right) => rights.has(right)), unknown };
}

/** The rights of a device this build knows, in display order; a right from a newer build is ignored. */
export function knownRights(device: Pick<Device, 'rights'>): DeviceRight[] {
  return DEVICE_RIGHTS.filter((right) => device.rights.includes(right));
}

/** A corrupt file is reported and read as an empty list: nobody is trusted because a file broke. */
export function parseDeviceList(text: string): { list: DeviceList; problem?: string } {
  try {
    return { list: DeviceList.fromJSON(text) };
  } catch (error) {
    return {
      list: new DeviceList(),
      problem: `devices.json could not be read (${error instanceof Error ? error.message : String(error)})`,
    };
  }
}

export function serializeDeviceList(list: DeviceList): string {
  return `${JSON.stringify(list.toJSON(), null, 2)}\n`;
}

export type DeviceLookup =
  | { ok: true; device: Device }
  | { ok: false; reason: 'none' }
  | { ok: false; reason: 'ambiguous'; matches: Device[] };

/** Find a device by exact id, else by a unique id prefix, else by exact (case-insensitive) name. */
export function findDevice(list: DeviceList, query: string): DeviceLookup {
  const q = query.trim().toLowerCase();
  if (q === '') return { ok: false, reason: 'none' };
  const devices = list.list();
  const exact = devices.find((device) => device.id === q);
  if (exact) return { ok: true, device: exact };
  const byPrefix = devices.filter((device) => device.id.startsWith(q));
  const matches =
    byPrefix.length > 0 ? byPrefix : devices.filter((device) => device.name.toLowerCase() === q);
  if (matches.length === 1) return { ok: true, device: matches[0]! };
  return matches.length === 0 ? { ok: false, reason: 'none' } : { ok: false, reason: 'ambiguous', matches };
}

/** Add rights to a device; every right it already has stays. */
export function allowRights(list: DeviceList, id: string, rights: readonly DeviceRight[]): Device {
  const current = list.get(id);
  if (!current) throw new Error(`no device ${id}`);
  return list.setRights(id, [...new Set([...current.rights, ...rights])]);
}

/** Remove rights from a device; a right this build does not know is left as it is. */
export function denyRights(list: DeviceList, id: string, rights: readonly DeviceRight[]): Device {
  const current = list.get(id);
  if (!current) throw new Error(`no device ${id}`);
  return list.setRights(
    id,
    current.rights.filter((right) => !(rights as readonly string[]).includes(right)),
  );
}

/** A new list with one device renamed; the package's list has no rename. */
export function renameDevice(
  list: DeviceList,
  id: string,
  name: string,
): { list: DeviceList; device: Device } {
  const trimmed = name.trim();
  if (trimmed === '') throw new Error('a device name cannot be empty');
  const file = list.toJSON();
  const entry = file.devices.find((device) => device.id === id);
  if (!entry) throw new Error(`no device ${id}`);
  entry.name = trimmed;
  return { list: DeviceList.fromJSON(file), device: entry };
}

/** Whether a device may carry this kind of answer to a question (ADR 0030): permission needs `grant`. */
export function mayAnswer(
  device: Pick<Device, 'rights' | 'revokedAt'>,
  kind: 'permission' | 'reply' | 'person',
): boolean {
  if (device.revokedAt !== undefined) return false;
  return device.rights.includes(kind === 'permission' ? 'grant' : 'reply');
}

/**
 * Bring the in-memory list up to date with a freshly read file (`lotsman devices` writes it while
 * `listen` runs): new devices are added, rights and addresses follow the file, a device the file
 * revokes is revoked here, which closes its channel. A device the file lacks stays; nothing is
 * un-revoked. Returns whether anything changed.
 */
export function mergeDeviceList(into: DeviceList, from: DeviceList): boolean {
  let changed = false;
  for (const device of from.list()) {
    let current = into.get(device.id);
    if (!current) {
      current = into.add(
        {
          id: device.id,
          name: device.name,
          fingerprint: device.fingerprint,
          publicKey: device.publicKey,
          addresses: [...device.addresses],
          rights: [...device.rights],
          addedAt: device.addedAt,
        },
        device.addedAt,
      );
      changed = true;
    } else {
      const same =
        current.rights.length === device.rights.length &&
        current.rights.every((right) => device.rights.includes(right));
      if (!same) {
        into.setRights(device.id, [...device.rights]);
        changed = true;
      }
      for (const address of device.addresses) {
        if (!current.addresses.includes(address)) {
          into.addAddress(device.id, address);
          changed = true;
        }
      }
    }
    if (device.revokedAt !== undefined && current.revokedAt === undefined) {
      into.revoke(device.id, device.revokedAt);
      changed = true;
    }
  }
  return changed;
}
