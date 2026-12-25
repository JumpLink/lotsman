/**
 * Paired devices over the internet (ADR 0059): which device may, how far that is, and how a person is told.
 *
 * Whether a device may be met over the relay is kept in the device list beside its rights, but it is none:
 * it says which way leads to this device, not what may be done here. So pairing does not grant it and `all`
 * does not contain it.
 *
 * No `gi://`, no file access of its own.
 */

import { RelayError, RelayRooms, type Device, type DeviceList, type RelayErrorCode } from '@gjsify/peer';

import { _, fmt } from './i18n.ts';

const INTERNET = 'internet';

export const mayMeetOverInternet = (device: Pick<Device, 'rights' | 'revokedAt'> | undefined): boolean =>
  device !== undefined && device.revokedAt === undefined && device.rights.includes(INTERNET);

export function setInternet(list: DeviceList, id: string, on: boolean): Device {
  const device = list.get(id);
  if (!device) throw new Error(`no device ${id}`);
  const others = device.rights.filter((right) => right !== INTERNET);
  return list.setRights(id, on ? [...others, INTERNET] : others);
}

/**
 * The room secrets, of which only those of devices that may are given out. Every paired device gets one when
 * the two meet directly, so that switching it on later works from where the person is.
 */
export class AllowedRooms extends RelayRooms {
  readonly #devices: DeviceList;

  constructor(devices: DeviceList, path?: string) {
    super(path);
    this.#devices = devices;
  }

  override get(deviceId: string): ReturnType<RelayRooms['get']> {
    return mayMeetOverInternet(this.#devices.get(deviceId)) ? super.get(deviceId) : undefined;
  }

  knows(deviceId: string): boolean {
    return super.get(deviceId) !== undefined;
  }
}

/**
 * How it stands with a device over the internet: `ready`, this device waits for it at the relay; `unmet`, the
 * two have not met directly since both can do this; else what the relay's client failed with.
 */
export type InternetState = 'ready' | 'unmet' | RelayErrorCode;

const STATES: readonly string[] = [
  'ready',
  'unmet',
  'denied',
  'no-peer',
  'busy',
  'protocol',
  'closed',
  'timeout',
  'unreachable',
  'address',
] satisfies InternetState[];

export const isInternetState = (value: unknown): value is InternetState =>
  typeof value === 'string' && STATES.includes(value);

/** A device that waits at the relay tries again within 75 s after a failure, and each try ends after 10 s. */
const FAILURE_FRESH_MS = 100_000;

/** What the endpoint reported about the relay, per device. */
export class InternetStates {
  readonly #now: () => number;
  readonly #waited = new Set<string>();
  readonly #failed = new Map<string, { code: RelayErrorCode; at: number }>();

  constructor(now: () => number) {
    this.#now = now;
  }

  waiting(deviceId: string): void {
    this.#waited.add(deviceId);
    this.#failed.delete(deviceId);
  }

  failed(deviceId: string, error: unknown): void {
    // `no-peer` is an answer: the relay is fine, and the other device is not there.
    if (!(error instanceof RelayError) || error.code === 'no-peer') return;
    this.#failed.set(deviceId, { code: error.code, at: this.#now() });
  }

  /** `undefined` before the first news. A failure that is not repeated was one of dialling, not of waiting. */
  of(deviceId: string): InternetState | undefined {
    const failure = this.#failed.get(deviceId);
    const hasWaited = this.#waited.has(deviceId);
    if (failure && (!hasWaited || this.#now() - failure.at < FAILURE_FRESH_MS)) return failure.code;
    return hasWaited ? 'ready' : undefined;
  }

  clear(): void {
    this.#waited.clear();
    this.#failed.clear();
  }
}

/** What a surface knows of a device here. */
export interface InternetView {
  readonly name: string;
  readonly internet: boolean;
  readonly connected: boolean;
  readonly relayed: boolean;
  readonly internetState: InternetState | null;
}

/** The line under the switch of one device. */
export function internetStatus(device: InternetView, hasRelay: boolean): string {
  if (!hasRelay) return _('Needs a relay. You can set one up below.');
  if (!device.internet) return _('Off. The two find each other on the same network only.');
  if (device.connected && device.relayed) return _('Connected over the internet now.');
  switch (device.internetState) {
    case null:
      return _('On.');
    case 'unmet':
      return fmt(
        _(
          'Almost there: bring {name} onto the same network as this device once. Then it works from anywhere.',
        ),
        { name: device.name },
      );
    case 'ready':
      return fmt(_('Ready. {name} needs the relay too, and this switch turned on for this device.'), {
        name: device.name,
      });
    default:
      return relayProblem(device.internetState);
  }
}

/** The line under the relay itself, from what its devices report. */
export function relayStatus(devices: readonly InternetView[]): string {
  const on = devices.filter((device) => device.internet);
  if (on.length === 0) return _('Set up. Now turn on “Reach over the internet” for a device above.');
  const states = on.map((device) => device.internetState);
  if (states.includes('ready') || on.some((device) => device.connected && device.relayed))
    return _('Working.');
  const problem = states.find((state) => state !== null && state !== 'unmet');
  if (problem) return relayProblem(problem);
  return states.includes('unmet')
    ? _('Set up. It is used once your devices have met on the same network.')
    : _('Set up.');
}

/** What went wrong at the relay, and what helps, for somebody who does not know how it works. */
export function relayProblem(state: InternetState): string {
  switch (state) {
    case 'denied':
      return _('The relay does not know this device any more. Remove the relay here and set it up again.');
    case 'busy':
      return _('The relay is full at the moment. Lotsman tries again by itself.');
    case 'protocol':
      return _('The relay and Lotsman do not understand each other. Update both.');
    case 'address':
      return _('The address of the relay is wrong. Remove the relay here and set it up again.');
    default:
      return _('The relay does not answer. Is this device online, and does the relay run?');
  }
}

/** Why setting up a relay with its line did not work. */
export function setUpProblem(error: unknown): string {
  const code = error instanceof RelayError ? error.code : null;
  switch (code) {
    case null:
      return error instanceof Error ? error.message : String(error);
    case 'address':
      return _(
        'That is not the line from the relay. It looks like wss://relay.example.org#… and has no spaces.',
      );
    case 'denied':
      return _('The relay did not accept the line. It works once and for 15 minutes: make a new one there.');
    default:
      return relayProblem(code);
  }
}

/** What a person has to do after a device got lost, beyond this device. */
export function lostDeviceSteps(others: readonly string[], relayHost: string | null): string[] {
  return [
    ...(others.length > 0
      ? [
          fmt(_('Lock it out on your other devices too: {names}. Each one decides for itself.'), {
            names: others.join(', '),
          }),
        ]
      : []),
    ...(relayHost === null
      ? []
      : [
          fmt(
            _(
              'Remove it from your relay ({host}): “gjsify-relay list” shows it, “gjsify-relay revoke” removes it.',
            ),
            {
              host: relayHost,
            },
          ),
        ]),
  ];
}
