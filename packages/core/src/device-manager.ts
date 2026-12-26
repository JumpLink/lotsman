/**
 * Everything a person does with the paired devices, in one place: list, rename, revoke, turn a right
 * on or off, show a pairing code, pair with another device's code (ADR 0030, plan 2.1 and 2.8).
 *
 * **One core for the CLI (`lotsman devices …`) and the window (Preferences → Devices).** Both are thin:
 * they read what the manager returns and draw or print it. A change that could not be made comes back
 * as `{ ok: false, message }` with a sentence for the person; nothing here prints or throws at a surface.
 *
 * No `gi://`, no file access: a host hands in a {@link DeviceStore} (two files under the state
 * directory); who is connected comes from the presence the node's process writes (`store.presence`).
 * Pairing pulls in `@gjsify/peer`'s TLS endpoint, so it runs on GJS and Node alike.
 *
 * A change reads the list fresh, refuses to run on a file it could not read (instead of writing an empty
 * list over it) and writes back at once; a running node picks the file up within seconds.
 */

import { networkInterfaces } from 'node:os';

import {
  PairingSession,
  PeerEndpoint,
  enrolAtRelay,
  parsePairingUri,
  parseRelayInvite,
  parseRelayUrl,
  type Device,
  type DeviceIdentity,
  type DeviceList,
  type RelayAccess,
} from '@gjsify/peer';

import {
  DEVICES_APP_ID,
  DEVICE_RIGHTS,
  allowRights,
  denyRights,
  findDevice,
  knownRights,
  parseRights,
  renameDevice,
  type DeviceRight,
} from './devices.ts';
import {
  lostDeviceSteps,
  mayMeetOverInternet,
  relayStatus,
  setInternet,
  setUpProblem,
  type InternetState,
} from './devices-internet.ts';
import { _, fmt } from './i18n.ts';
import { DEVICE_LISTEN_HOST, type DevicePresence } from './questions/device-node.ts';

/** The two files of ADR 0030, however a host keeps them. */
export interface DeviceStore {
  /** The list; `problem` says why a file could not be read (the list is then empty). */
  read(): { list: DeviceList; problem?: string };
  write(list: DeviceList): void;
  /** What the process that runs the node last said about who is connected; absent or stale: nothing. */
  presence?(): readonly DevicePresence[];
  /** The port the running node takes connections on; `null` when none runs or it did not say. */
  nodePort?(): number | null;
  /** This device's keys; generated on first use. */
  identity(): DeviceIdentity;
  /** The person's relay and this device's key for it (ADR 0059). Absent: this host keeps none. */
  readonly relay?: {
    read(): { access?: RelayAccess; problem?: string };
    /** `null` removes it. */
    write(access: RelayAccess | null): void;
  };
}

export type Failure = { readonly ok: false; readonly message: string };
export type Done<T = unknown> = { readonly ok: true } & T;

/** One row of the device list: what a surface shows. */
export interface DeviceView {
  readonly id: string;
  readonly name: string;
  /** The rights this build knows, in display order. */
  readonly rights: readonly DeviceRight[];
  readonly revoked: boolean;
  /** A channel to it is open right now (only known where a node runs). */
  readonly connected: boolean;
  /** When it was last seen (ms since the epoch), if ever. */
  readonly lastSeen: number | null;
  /** It may be met over the internet (ADR 0059). */
  readonly internet: boolean;
  /** Connected through the relay right now. */
  readonly relayed: boolean;
  /** `null` while no node runs, no relay is set up or it may not. */
  readonly internetState: InternetState | null;
}

/** The relay as a surface shows it. */
export interface RelayView {
  /** Its name, without the parts nobody needs to read. */
  readonly host: string;
  readonly url: string;
  readonly status: string;
}

/** Non-loopback IPv4 addresses with the port: what a pairing code offers the other device to dial. */
export function candidateAddresses(port: number): string[] {
  const found: string[] = [];
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (!entry.internal && entry.family === 'IPv4') found.push(`${entry.address}:${port}`);
    }
  }
  return found;
}

/** The port of `host:port`. */
const portOf = (address: string): string => address.slice(address.lastIndexOf(':') + 1);

/** An address that means "this machine" to whoever reads it, so nothing another device should keep. */
const isLoopback = (address: string): boolean => /^(127\.|localhost:|\[::1\])/.test(address);

/** How many addresses of the node a code carries at most: with every one, a QR code has more dots to scan. */
const MAX_NODE_ADDRESSES = 8;

/**
 * Where a device just paired is found from now on. The pairing ran on a port of its own that closes with it;
 * the code also names the port of the node (`offerPairing`), and that is the one to keep. The beacon finds a
 * device on the same network without this; a server elsewhere is found by nothing else. A code that names
 * no other port (an older device, or no node running there) changes nothing.
 */
function keepNodeAddresses(list: DeviceList, id: string, offered: readonly string[]): void {
  const pairedAt = list.get(id)?.addresses ?? [];
  const ports = new Set(pairedAt.map(portOf));
  const lasting = offered.filter((address) => !ports.has(portOf(address)) && !isLoopback(address));
  if (lasting.length === 0) return;
  for (const address of pairedAt) list.removeAddress(id, address);
  for (const address of lasting) list.addAddress(id, address);
}

function view(device: Device, connected: boolean, seen?: DevicePresence): DeviceView {
  const lastSeen = Math.max(device.lastSeen ?? 0, seen?.lastSeen ?? 0);
  return {
    id: device.id,
    name: device.name,
    rights: knownRights(device),
    revoked: device.revokedAt !== undefined,
    connected: connected && device.revokedAt === undefined,
    lastSeen: lastSeen > 0 ? lastSeen : null,
    internet: mayMeetOverInternet(device),
    relayed: connected && seen?.relayed === true,
    internetState: seen?.internet ?? null,
  };
}

function hostOf(url: string): string {
  const { host, port, isSecure } = parseRelayUrl(url);
  return port === (isSecure ? 443 : 80) ? host : `${host}:${port}`;
}

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** One line under a device's name: connected now, revoked, when it was last seen, or never. */
export function deviceStatus(device: DeviceView): string {
  if (device.revoked) return _('Locked out');
  if (device.connected) return device.relayed ? _('Connected now, over the internet') : _('Connected now');
  if (device.lastSeen === null) return _('Not seen yet');
  return fmt(_('Last seen {when}'), {
    when: new Date(device.lastSeen).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }),
  });
}

export interface DeviceManagerOptions {
  readonly store: DeviceStore;
  /** The name this device shows others. */
  readonly name: () => string;
  /** The addresses a pairing code offers for a port. Default: this device's LAN addresses. */
  readonly addresses?: (port: number) => string[];
}

/** A pairing code this device shows: the other device scans or pastes it within five minutes. */
export interface PairingOffer {
  /** The text for the QR code and the copy button. */
  readonly uri: string;
  /** When the code stops working. */
  readonly expiresAt: Date;
  readonly state: () => 'open' | 'used' | 'expired' | 'closed';
  /** Resolves when the other device paired (`device`), or when the offer ended without one (`null`). */
  readonly done: Promise<{ device: Device | null; message: string }>;
  /** Stop listening; nothing is added after this. */
  close(): Promise<void>;
}

export class DeviceManager {
  readonly #options: DeviceManagerOptions;

  constructor(options: DeviceManagerOptions) {
    this.#options = options;
  }

  /** The devices, newest pairing last; a list that cannot be read is reported through `problem`. */
  list(): { devices: DeviceView[]; problem?: string } {
    const { list, problem } = this.#options.store.read();
    const seen = new Map((this.#options.store.presence?.() ?? []).map((entry) => [entry.id, entry]));
    return {
      devices: list.list().map((device) => {
        const entry = seen.get(device.id);
        return view(device, entry?.connected === true, entry);
      }),
      ...(problem ? { problem } : {}),
    };
  }

  rename(query: string, name: string): Done<{ device: DeviceView }> | Failure {
    return this.#change(query, (list, device) => {
      let renamed;
      try {
        renamed = renameDevice(list, device.id, name);
      } catch (error) {
        return { ok: false, message: reason(error) };
      }
      return { next: renamed.list, device: renamed.device };
    });
  }

  /** Refuse a device from now on; the entry stays so it stays recognised. */
  revoke(query: string): Done<{ device: DeviceView }> | Failure {
    return this.#change(query, (list, device) => {
      list.revoke(device.id);
      return { next: list, device: list.get(device.id) ?? device };
    });
  }

  /**
   * Where a device is found that no beacon reaches: on another network, behind a new address. Paired devices
   * cannot pair again to learn it. A running node takes it up within seconds.
   */
  addAddress(query: string, address: string): Done<{ device: DeviceView }> | Failure {
    const match = /^[A-Za-z0-9.-]+:(\d{1,5})$/.exec(address);
    if (!match || Number(match[1]) < 1 || Number(match[1]) > 65535)
      return {
        ok: false,
        message: fmt(_('"{address}" is not an address like server.example:47700'), { address }),
      };
    return this.#change(query, (list, device) => ({
      next: list,
      device: list.addAddress(device.id, address),
    }));
  }

  /** `names` are right names as typed (`view`, `reply,grant`, `all`). */
  allow(query: string, names: readonly string[]): Done<{ device: DeviceView }> | Failure {
    return this.#rights(query, names, true);
  }

  deny(query: string, names: readonly string[]): Done<{ device: DeviceView }> | Failure {
    return this.#rights(query, names, false);
  }

  /** One right on or off, as a switch does it. */
  setRight(query: string, right: DeviceRight, on: boolean): Done<{ device: DeviceView }> | Failure {
    return this.#rights(query, [right], on);
  }

  /** Whether the device may be met over the relay. Off for every new device. */
  setInternet(query: string, on: boolean): Done<{ device: DeviceView }> | Failure {
    return this.#change(query, (list, device) => {
      if (on && device.revokedAt !== undefined)
        return { ok: false, message: fmt(_('{id} is revoked; pair it again first'), { id: device.id }) };
      return { next: list, device: setInternet(list, device.id, on) };
    });
  }

  /** The relay this device uses, `null` without one. `problem`: its file cannot be read. */
  relay(): { relay: RelayView | null; problem?: string } {
    const { access, problem } = this.#options.store.relay?.read() ?? {};
    if (!access) return { relay: null, ...(problem ? { problem } : {}) };
    return {
      relay: { host: hostOf(access.url), url: access.url, status: relayStatus(this.list().devices) },
    };
  }

  /** `invite` is the line `gjsify-relay add` shows. `ca`: the authority that signed the relay's certificate. */
  async setUpRelay(invite: string, ca?: string): Promise<Done<{ host: string }> | Failure> {
    const { relay } = this.#options.store;
    if (!relay) return { ok: false, message: _('This device cannot use a relay.') };
    try {
      const { url, code } = parseRelayInvite(invite);
      relay.write(await enrolAtRelay({ url, ...(ca !== undefined ? { ca } : {}) }, code));
      return { ok: true, host: hostOf(url) };
    } catch (error) {
      return { ok: false, message: setUpProblem(error) };
    }
  }

  removeRelay(): void {
    this.#options.store.relay?.write(null);
  }

  /** What else has to be done when this device is lost, in order. */
  lostSteps(id: string): string[] {
    const others = this.list().devices.filter((device) => !device.revoked && device.id !== id);
    return lostDeviceSteps(
      others.map(({ name }) => name),
      this.relay().relay?.host ?? null,
    );
  }

  #rights(query: string, names: readonly string[], on: boolean): Done<{ device: DeviceView }> | Failure {
    const { rights, unknown } = parseRights(names);
    if (unknown.length > 0 || rights.length === 0) {
      return {
        ok: false,
        message: fmt(_('unknown right: {names} — use {rights}'), {
          names: unknown.join(', ') || '-',
          rights: DEVICE_RIGHTS.join(', '),
        }),
      };
    }
    return this.#change(query, (list, device) => {
      if (on && device.revokedAt !== undefined) {
        return { ok: false, message: fmt(_('{id} is revoked; pair it again first'), { id: device.id }) };
      }
      const changed = on ? allowRights(list, device.id, rights) : denyRights(list, device.id, rights);
      return { next: list, device: changed };
    });
  }

  /** Read fresh, find the device, let `apply` change it, write; refuses on an unreadable file. */
  #change(
    query: string,
    apply: (
      list: DeviceList,
      device: Device,
    ) => { next: DeviceList; device: Device } | { ok: false; message: string },
  ): Done<{ device: DeviceView }> | Failure {
    const { store } = this.#options;
    const { list, problem } = store.read();
    if (problem) {
      return {
        ok: false,
        message: fmt(_('{problem} — not changing it; fix or move the device list first'), { problem }),
      };
    }
    const found = findDevice(list, query);
    if (!found.ok) {
      return {
        ok: false,
        message:
          found.reason === 'ambiguous'
            ? fmt(_('"{query}" matches more than one device: {ids}'), {
                query,
                ids: found.matches.map((d) => d.id).join(', '),
              })
            : fmt(_('no device "{query}" — `lotsman devices list` shows the paired ones'), { query }),
      };
    }
    const result = apply(list, found.device);
    if ('ok' in result) return result;
    store.write(result.next);
    return { ok: true, device: view(result.device, false) };
  }

  /**
   * Open a pairing code: listens on `port` (default any), offers the LAN addresses, after `hosts` (names or
   * addresses this device cannot know itself: a public one, the end of a tunnel), and waits for the
   * other device to pair. The device lands in the list with every right (ADR 0030 amendment, 2026-12-14); a person can turn any off.
   */
  async offerPairing(
    options: { port?: number; hosts?: readonly string[] } = {},
  ): Promise<PairingOffer | Failure> {
    const { store } = this.#options;
    const hosts = options.hosts ?? [];
    const bad = hosts.find((host) => !/^[A-Za-z0-9.-]+$/.test(host));
    if (bad !== undefined)
      return {
        ok: false,
        message: fmt(_('"{address}" is not a host name or an IPv4 address (without a port)'), {
          address: bad,
        }),
      };
    const first = store.read();
    if (first.problem) {
      return {
        ok: false,
        message: fmt(_('{problem} — not changing it; fix or move the device list first'), {
          problem: first.problem,
        }),
      };
    }
    const identity = store.identity();
    const name = this.#options.name();
    let session: PairingSession | undefined;
    const endpoint = new PeerEndpoint({
      identity,
      app: DEVICES_APP_ID,
      name,
      devices: first.list,
      pairing: () => session,
    });
    let port: number;
    try {
      port = await endpoint.listen(options.port ?? 0, DEVICE_LISTEN_HOST);
    } catch (error) {
      await endpoint.close().catch(() => undefined);
      return { ok: false, message: fmt(_('pairing failed: {reason}'), { reason: reason(error) }) };
    }
    const reachedAt = (at: number): string[] => [
      ...new Set([
        ...hosts.map((host) => `${host}:${at}`),
        ...(this.#options.addresses ?? candidateAddresses)(at),
      ]),
    ];
    const nodePort = store.nodePort?.() ?? null;
    const created = new PairingSession({
      app: DEVICES_APP_ID,
      deviceId: identity.deviceId,
      fingerprint: identity.fingerprint,
      name,
      addresses: [
        ...reachedAt(port),
        ...(nodePort === null ? [] : reachedAt(nodePort).slice(0, MAX_NODE_ADDRESSES)),
      ],
    });
    session = created;
    let paired: Device | undefined;
    let closed = false;
    endpoint.on('paired', (device: Device) => {
      paired = device;
    });
    const startedAt = Date.now();
    const state = (): 'open' | 'used' | 'expired' | 'closed' =>
      paired ? 'used' : closed ? 'closed' : created.state === 'open' ? 'open' : 'expired';
    const shut = once(async () => {
      closed = true;
      await endpoint.close().catch(() => undefined);
    });
    const done = (async () => {
      while (!paired && !closed && created.state === 'open') await sleep(500);
      if (paired) {
        // Add it to the list as it is *now*: a rename or a right changed while the code was open stays.
        try {
          const latest = store.read();
          if (!latest.problem && !latest.list.get((paired as Device).id)) {
            const device = paired as Device;
            latest.list.add(
              {
                id: device.id,
                name: device.name,
                fingerprint: device.fingerprint,
                publicKey: device.publicKey,
                addresses: [...device.addresses],
                rights: [...DEVICE_RIGHTS],
                addedAt: device.addedAt,
              },
              device.addedAt,
            );
            store.write(latest.list);
          } else if (latest.problem) {
            throw new Error(latest.problem);
          }
        } catch (error) {
          await shut();
          return { device: null, message: fmt(_('pairing failed: {reason}'), { reason: reason(error) }) };
        }
      }
      await shut();
      if (paired) {
        return {
          device: paired as Device,
          message: fmt(
            _(
              'paired with {name} ({id}) with rights {rights}; `lotsman devices deny {id} <right>` takes one away',
            ),
            { name: (paired as Device).name, id: (paired as Device).id, rights: DEVICE_RIGHTS.join(', ') },
          ),
        };
      }
      return {
        device: null,
        message: fmt(_('pairing {state}; nothing was added'), { state: closed ? 'closed' : created.state }),
      };
    })();
    return {
      uri: created.uri,
      expiresAt: new Date(startedAt + PAIRING_WINDOW_MS),
      state,
      done,
      close: async () => {
        await shut();
        await done;
      },
    };
  }

  /** Pair with the code another device shows. The device lands in the list with every right. */
  async pairWith(code: string): Promise<Done<{ device: DeviceView; message: string }> | Failure> {
    const { store } = this.#options;
    const { list, problem } = store.read();
    if (problem) {
      return {
        ok: false,
        message: fmt(_('{problem} — not changing it; fix or move the device list first'), { problem }),
      };
    }
    let payload;
    try {
      payload = parsePairingUri(code.trim());
    } catch (error) {
      return {
        ok: false,
        message: fmt(_('that is not a pairing code: {reason}'), { reason: reason(error) }),
      };
    }
    const endpoint = new PeerEndpoint({
      identity: store.identity(),
      app: DEVICES_APP_ID,
      name: this.#options.name(),
      devices: list,
    });
    try {
      const device = await endpoint.pair(payload);
      list.setRights(device.id, [...DEVICE_RIGHTS]);
      keepNodeAddresses(list, device.id, payload.addresses);
      store.write(list);
      return {
        ok: true,
        device: view(list.get(device.id) ?? device, false),
        message: fmt(
          _(
            'paired with {name} ({id}) with rights {rights}; `lotsman devices deny {id} <right>` takes one away',
          ),
          { name: device.name, id: device.id, rights: DEVICE_RIGHTS.join(', ') },
        ),
      };
    } catch (error) {
      return { ok: false, message: fmt(_('pairing failed: {reason}'), { reason: reason(error) }) };
    } finally {
      await endpoint.close().catch(() => undefined);
    }
  }
}

/** A pairing code is good for five minutes (`PairingSession`'s own window). */
export const PAIRING_WINDOW_MS = 5 * 60_000;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function once(fn: () => Promise<void>): () => Promise<void> {
  let running: Promise<void> | undefined;
  return () => (running ??= fn());
}
