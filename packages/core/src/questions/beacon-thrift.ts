/**
 * What the LAN beacon of `@gjsify/peer` needs to be cheap (ADR 0030). It goes out every five seconds for as long
 * as a node runs, and every device of the network hears it once per address it was sent to.
 *
 * - **Where it is sent.** The package asks `networkInterfaces()` twice per beacon, which on GJS starts the `ip`
 *   program and waits for it. `BeaconTargets` asks again only when the system's own address tables differ.
 * - **What is checked.** Each one heard costs an Ed25519 check in plain JavaScript, tens of milliseconds on a
 *   phone, and tells nothing of a device that is connected. `SoughtDevices` leaves those out.
 *
 * Both belong into the package itself; until they are there, this is where they are.
 */

import { readFileSync } from 'node:fs';

import { allNodesTargets, broadcastTargets, DeviceList, type Device } from '@gjsify/peer';

/** Every address of this machine with its network, as Linux keeps them; elsewhere there are no such files. */
const ADDRESS_TABLES = ['/proc/net/fib_trie', '/proc/net/if_inet6'];

function addressTables(): string | null {
  try {
    return ADDRESS_TABLES.map((path) => readFileSync(path, 'utf8')).join('\n');
  } catch {
    return null;
  }
}

/**
 * `ip` names an interface with the one behind it: `eth0@if4` in a container, `eth0.7@eth0` for a VLAN. As the
 * scope of an address only the first part exists; with the rest no beacon went out there, and each try was an error.
 */
const withoutPeer = (target: string): string => target.replace(/@.*$/, '');

export class BeaconTargets {
  readonly #tables: () => string | null;
  readonly #find: () => string[];
  #known: { readonly tables: string; readonly targets: string[] } | null = null;

  constructor(
    tables: () => string | null = addressTables,
    find: () => string[] = () => [...broadcastTargets(), ...allNodesTargets()],
  ) {
    this.#tables = tables;
    this.#find = find;
  }

  /** Where a beacon goes now: a changed address is seen with the very next one. "Nowhere" is not remembered. */
  now(): string[] {
    const tables = this.#tables();
    if (tables !== null && this.#known?.tables === tables) return this.#known.targets;
    const targets = this.#find().map(withoutPeer);
    this.#known = tables !== null && targets.length > 0 ? { tables, targets } : null;
    return targets;
  }
}

/**
 * How long a sighting of a connected device is good for. Well inside the minute `CandidateBook` keeps one, so
 * that a device whose channel breaks is dialled where it was last heard, at once, as before.
 */
export const SIGHTING_FRESH_MS = 25_000;

/** The paired devices a beacon is checked against: those it could tell something new about. */
export class SoughtDevices extends DeviceList {
  readonly #all: DeviceList;
  readonly #connected: (id: string) => boolean;
  readonly #now: () => number;
  readonly #heard = new Map<string, number>();

  constructor(all: DeviceList, connected: (id: string) => boolean, now: () => number = Date.now) {
    super();
    this.#all = all;
    this.#connected = connected;
    this.#now = now;
  }

  /** A beacon of this device was good. */
  heard(id: string): void {
    this.#heard.set(id, this.#now());
  }

  override list(): Device[] {
    const now = this.#now();
    return this.#all
      .list()
      .filter(
        ({ id, revokedAt }) =>
          revokedAt === undefined &&
          !(this.#connected(id) && now - (this.#heard.get(id) ?? -Infinity) < SIGHTING_FRESH_MS),
      );
  }
}
