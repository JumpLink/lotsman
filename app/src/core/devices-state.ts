/**
 * The device files under the state directory (ADR 0030): `devices/identity.json` (this device's keys,
 * written by `@gjsify/peer`, `0600` in a `0700` directory) and `devices/devices.json` (the paired
 * devices and their rights, `0600`). Neither holds a credential in the sense of guardrail 1.
 */

import { FileInbox } from './file-inbox.ts';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import {
  DeviceList,
  loadOrCreateIdentity,
  loadRelayAccess,
  saveRelayAccess,
  type DeviceIdentity,
  type RelayAccess,
} from '@gjsify/peer';
import {
  DeviceNode,
  NodeLock,
  isInternetState,
  type DevicePresence,
  type DeviceStore,
  parseDeviceList,
  serializeDeviceList,
  type DeviceNodeOptions,
  type QuestionBook,
  type SessionSource,
} from '@lotsman/core';

import { ensureDir, writePrivateFile } from './private-file.ts';

interface DevicePaths {
  readonly dir: string;
  readonly identityFile: string;
  readonly devicesFile: string;
  /** Who runs this profile's peer node (`listen` or the window); see `NodeLock`. */
  readonly nodeLockFile: string;
  /** Who is connected, as the process running the node last wrote it. */
  readonly presenceFile: string;
  /** The relay's address and this device's key for it (ADR 0059). */
  readonly relayFile: string;
  /** The secrets this device shares with others to meet them there. */
  readonly relayRoomsFile: string;
}

export function devicePaths(stateDir: string): DevicePaths {
  const dir = join(stateDir, 'devices');
  return {
    dir,
    identityFile: join(dir, 'identity.json'),
    devicesFile: join(dir, 'devices.json'),
    nodeLockFile: join(dir, 'node.lock'),
    presenceFile: join(dir, 'presence.json'),
    relayFile: join(dir, 'relay.json'),
    relayRoomsFile: join(dir, 'relay-rooms.json'),
  };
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

/** The two files as the shared `DeviceManager` reads and writes them. */
export function deviceStore(paths: DevicePaths): DeviceStore {
  return {
    read: () => {
      let problem: string | undefined;
      const list = readDevices(paths, (p) => (problem = p));
      return problem ? { list, problem } : { list };
    },
    write: (list) => writeDevices(paths, list),
    presence: () => readPresence(paths),
    nodePort: () => readNodePort(paths),
    identity: () => deviceIdentity(paths),
    relay: {
      read: () => readRelay(paths),
      write: (access) => {
        ensureDir(paths.dir);
        if (access) saveRelayAccess(paths.relayFile, access);
        else rmSync(paths.relayFile, { force: true });
      },
    },
  };
}

/** The relay as set up on this device. A file that cannot be read is reported: without it, no relay. */
export function readRelay(paths: DevicePaths): { access?: RelayAccess; problem?: string } {
  try {
    const access = loadRelayAccess(paths.relayFile);
    return access ? { access } : {};
  } catch (error) {
    return {
      problem: `relay.json could not be read (${error instanceof Error ? error.message : String(error)})`,
    };
  }
}

/** A presence file older than this is a node that is gone: nobody is connected. */
const PRESENCE_FRESH_MS = 20_000;

/**
 * How long the file may say the same before it is written again, so that it stays fresh to its readers. The node
 * looks every three seconds, and a write is a write to the disk each time (`fsync`): on a phone, all night.
 */
const PRESENCE_REWRITE_MS = 9_000;

/** What the node's process wrote; a stale file keeps its last-seen times but says nobody is connected. */
export function readPresence(paths: DevicePaths, now: () => number = Date.now): DevicePresence[] {
  try {
    const file = JSON.parse(readFileSync(paths.presenceFile, 'utf8')) as {
      writtenAt?: string;
      devices?: DevicePresence[];
    };
    const fresh = now() - Date.parse(file.writtenAt ?? '') <= PRESENCE_FRESH_MS;
    return (file.devices ?? []).map(({ internet, relayed, ...entry }) => ({
      ...entry,
      connected: fresh && entry.connected === true,
      ...(fresh && relayed === true ? { relayed } : {}),
      ...(fresh && isInternetState(internet) ? { internet } : {}),
    }));
  } catch {
    return [];
  }
}

/** The port the running node takes connections on; `null` when the file is stale or does not say. */
export function readNodePort(paths: DevicePaths, now: () => number = Date.now): number | null {
  try {
    const file = JSON.parse(readFileSync(paths.presenceFile, 'utf8')) as {
      writtenAt?: string;
      port?: unknown;
    };
    const fresh = now() - Date.parse(file.writtenAt ?? '') <= PRESENCE_FRESH_MS;
    return fresh && typeof file.port === 'number' && file.port > 0 ? file.port : null;
  } catch {
    return null;
  }
}

export function writePresence(paths: DevicePaths, devices: readonly DevicePresence[], port = 0): void {
  // A new node knows nothing of the last one's sightings: the later time of the two stays.
  const before = new Map(readPresence(paths).map((entry) => [entry.id, entry.lastSeen ?? 0]));
  const merged = devices.map((entry) => {
    const seen = Math.max(entry.lastSeen ?? 0, before.get(entry.id) ?? 0);
    return { ...entry, lastSeen: seen > 0 ? seen : null };
  });
  writePrivateFile(
    paths.presenceFile,
    `${JSON.stringify({ writtenAt: new Date().toISOString(), port, devices: merged })}\n`,
    'presence',
  );
}

/**
 * `writePresence` for a node that looks every few seconds: the file is written when something changed, and often
 * enough otherwise to stay fresh.
 */
export function presenceWriter(
  paths: DevicePaths,
  now: () => number = Date.now,
): (devices: readonly DevicePresence[], port?: number) => void {
  let written = { said: '', at: -Infinity };
  return (devices, port) => {
    const said = JSON.stringify([
      port,
      devices.map(({ id, connected, relayed, internet }) => [id, connected, relayed, internet]),
    ]);
    if (said === written.said && Math.abs(now() - written.at) < PRESENCE_REWRITE_MS) return;
    writePresence(paths, devices, port);
    written = { said, at: now() };
  };
}

/** The lock that keeps `listen` and the window from both running a node for this profile. */
export function nodeLock(paths: DevicePaths): NodeLock {
  return new NodeLock({ file: paths.nodeLockFile });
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
  /** The sessions this device shows to a device with `view` (ADR 0034). */
  readonly sessions?: SessionSource;
  /** Serve a device's tunnel to this profile's session host (plan 4.8). */
  readonly tunnels?: DeviceNodeOptions['tunnels'];
  /** Hand sessions over to a device with `move` (ADR 0040). Absent: this process hands none over. */
  readonly takeOver?: DeviceNodeOptions['takeOver'];
  /** Take a session another device offers (ADR 0040). Absent: every offer is refused. */
  readonly takeOffer?: DeviceNodeOptions['takeOffer'];
  /** Answer what another device asks about copied settings (ADR 0070). Absent: nobody can be asked here. */
  readonly copies?: DeviceNodeOptions['copies'];
  /** A session moved, here or on another device: the process refreshes what it shows. */
  readonly moved?: DeviceNodeOptions['moved'];
}): { node: DeviceNode; refresh: () => void; inbox: FileInbox } {
  const paths = devicePaths(options.stateDir);
  const devices = readDevices(paths, options.onProblem);
  // ADR 0036 §3: files land in the state directory, never in a working folder; pruned at start and hourly.
  const inbox = new FileInbox(join(options.stateDir, 'devices', 'inbox'));
  const prune = () => {
    try {
      inbox.prune();
      for (const device of devices.list()) if (device.revokedAt !== undefined) inbox.forget(device.id);
    } catch (error) {
      options.log(`inbox not pruned: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  prune();
  const timer = setInterval(prune, 60 * 60 * 1000) as unknown as { unref?: () => void };
  timer.unref?.();
  let relayProblem = '';
  const relayAccess = (): RelayAccess | undefined => {
    const { access, problem = '' } = readRelay(paths);
    if (problem !== relayProblem && problem !== '') options.log(problem);
    relayProblem = problem;
    return access;
  };
  const node = new DeviceNode({
    identity: deviceIdentity(paths),
    devices,
    name: options.name,
    questions: options.questions,
    answer: options.answer,
    ...(options.sessions ? { sessions: options.sessions } : {}),
    ...(options.tunnels ? { tunnels: options.tunnels } : {}),
    ...(options.takeOver ? { takeOver: options.takeOver } : {}),
    ...(options.takeOffer ? { takeOffer: options.takeOffer } : {}),
    ...(options.copies ? { copies: options.copies } : {}),
    ...(options.moved ? { moved: options.moved } : {}),
    files: {
      accept: (device, offer) => inbox.accept(device.id, offer),
      received: (device, offer, path) => {
        inbox.received(device.id, device.name, offer, path);
        options.log(`${device.name}: sent a file (${offer.size} bytes), in the inbox`);
      },
    },
    ...(options.port !== undefined ? { port: options.port } : {}),
    relay: { access: relayAccess, roomsFile: paths.relayRoomsFile },
    log: options.log,
  });
  const sayPresence = presenceWriter(paths);
  // `lotsman devices` writes the file from another process; a file that cannot be read changes nothing.
  const refresh = () => {
    let broken = false;
    const fresh = readDevices(paths, () => (broken = true));
    if (!broken) node.refreshDevices(fresh);
    try {
      sayPresence(node.presence(), node.port);
    } catch (error) {
      options.log(`presence not written: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  return { node, refresh, inbox };
}
