/**
 * The device files under the state directory (ADR 0030): `devices/identity.json` (this device's keys,
 * written by `@gjsify/peer`, `0600` in a `0700` directory) and `devices/devices.json` (the paired
 * devices and their rights, `0600`). Neither holds a credential in the sense of guardrail 1.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { DeviceList, loadOrCreateIdentity, type DeviceIdentity } from '@gjsify/peer';
import {
  DeviceNode,
  parseDeviceList,
  serializeDeviceList,
  type DeviceNodeOptions,
  type QuestionBook,
} from '@lotsman/core';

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

/** This device's peer node for `lotsman listen` (ADR 0030); not started, the caller starts and stops it. */
export function openDeviceNode(options: {
  readonly stateDir: string;
  readonly name: string;
  readonly port?: number;
  readonly questions: QuestionBook;
  readonly answer: DeviceNodeOptions['answer'];
  readonly onProblem: (problem: string) => void;
  readonly log: (line: string) => void;
}): { node: DeviceNode; refresh: () => void } {
  const paths = devicePaths(options.stateDir);
  const devices = readDevices(paths, options.onProblem);
  const node = new DeviceNode({
    identity: deviceIdentity(paths),
    devices,
    name: options.name,
    questions: options.questions,
    answer: options.answer,
    ...(options.port !== undefined ? { port: options.port } : {}),
    log: options.log,
  });
  // `lotsman devices` writes the file from another process; a file that cannot be read changes nothing.
  const refresh = () => {
    let broken = false;
    const fresh = readDevices(paths, () => (broken = true));
    if (!broken) node.refreshDevices(fresh);
  };
  return { node, refresh };
}
