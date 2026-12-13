/**
 * The device files under the state directory (ADR 0030): `devices/identity.json` (this device's keys,
 * written by `@gjsify/peer`, `0600` in a `0700` directory) and `devices/devices.json` (the paired
 * devices and their rights, `0600`). Neither holds a credential in the sense of guardrail 1.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { DeviceList, loadOrCreateIdentity, type DeviceIdentity } from '@gjsify/peer';
import { parseDeviceList, serializeDeviceList } from '@lotsman/core';

import { ensureDir, writePrivateFile } from './private-file.ts';

export interface DevicePaths {
  readonly dir: string;
  readonly identityFile: string;
  readonly devicesFile: string;
}

export function devicePaths(stateDir: string): DevicePaths {
  const dir = join(stateDir, 'devices');
  return { dir, identityFile: join(dir, 'identity.json'), devicesFile: join(dir, 'devices.json') };
}

/** This device's identity; generated on first use. The directory is made `0700` before the key lands in it. */
export function deviceIdentity(paths: DevicePaths): DeviceIdentity {
  ensureDir(paths.dir);
  return loadOrCreateIdentity(paths.identityFile);
}

/** The device list. A missing file is an empty list; a corrupt one is reported and read as empty. */
export function readDevices(paths: DevicePaths, onProblem?: (problem: string) => void): DeviceList {
  if (!existsSync(paths.devicesFile)) return new DeviceList();
  const { list, problem } = parseDeviceList(readFileSync(paths.devicesFile, 'utf8'));
  if (problem) onProblem?.(problem);
  return list;
}

export function writeDevices(paths: DevicePaths, list: DeviceList): void {
  writePrivateFile(paths.devicesFile, serializeDeviceList(list), 'devices');
}
