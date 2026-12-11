/**
 * What the phone can be asked and told, one function per fact. The D-Bus names and paths are the ones
 * VibeOS's voice assistant Vibe uses (`apps/vibe/src/dictate-tools-*.c`): logind for the torch LED,
 * gnome-settings-daemon's Rfkill for airplane mode, NetworkManager for Wi-Fi and mobile data,
 * power-profiles-daemon for the battery saver, BlueZ, ModemManager for the mobile network, UPower,
 * the shell for brightness, the Clock's service for alarms. Without that service the alarms are kept in
 * GNOME Clocks' settings instead. Calls fall back the same way: the Dialer's service first, and without
 * it GNOME Calls' records for the history and its session-bus service for the live call.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { DatabaseSync } from '@gjsify/sqlite';

import { DeviceError, getAllProperties, getProperty, setProperty, typed } from './bus.ts';
import type { DeviceBus, DeviceContext, Target, Typed } from './bus.ts';

const NM: Target = {
  bus: 'system',
  name: 'org.freedesktop.NetworkManager',
  path: '/org/freedesktop/NetworkManager',
  iface: 'org.freedesktop.NetworkManager',
};
const RFKILL: Target = {
  bus: 'session',
  name: 'org.gnome.SettingsDaemon.Rfkill',
  path: '/org/gnome/SettingsDaemon/Rfkill',
  iface: 'org.gnome.SettingsDaemon.Rfkill',
};
const PPD: Target = {
  bus: 'system',
  name: 'net.hadess.PowerProfiles',
  path: '/net/hadess/PowerProfiles',
  iface: 'net.hadess.PowerProfiles',
};
const SHELL: Target = { bus: 'session', name: 'vibeos.Shell', path: '/vibeos/Shell', iface: 'vibeos.Shell' };
const UPOWER: Target = {
  bus: 'system',
  name: 'org.freedesktop.UPower',
  path: '/org/freedesktop/UPower/devices/DisplayDevice',
  iface: 'org.freedesktop.UPower.Device',
};
const CLOCK: Target = {
  bus: 'session',
  name: 'vibeos.Clock.Alarms',
  path: '/vibeos/Clock/Alarms',
  iface: 'vibeos.Clock.Alarms',
};
const DIALER: Target = {
  bus: 'session',
  name: 'vibeos.Dialer.Calls',
  path: '/vibeos/Dialer/Calls',
  iface: 'vibeos.Dialer.Calls',
};
const DBUS: Target = {
  bus: 'session',
  name: 'org.freedesktop.DBus',
  path: '/org/freedesktop/DBus',
  iface: 'org.freedesktop.DBus',
};
const LOGIND: Target = {
  bus: 'system',
  name: 'org.freedesktop.login1',
  path: '/org/freedesktop/login1/session/auto',
  iface: 'org.freedesktop.login1.Session',
};
const POWER: Target = {
  bus: 'session',
  name: 'org.gnome.SettingsDaemon.Power',
  path: '/org/gnome/SettingsDaemon/Power',
  iface: 'org.gnome.SettingsDaemon.Power.Screen',
};
const BLUEZ_NAME = 'org.bluez';
const MM_NAME = 'org.freedesktop.ModemManager1';
const MM_MODEM = 'org.freedesktop.ModemManager1.Modem';
const MM_MODEM3GPP = 'org.freedesktop.ModemManager1.Modem.Modem3gpp';
const GNOME_CALLS_NAME = 'org.gnome.Calls';
const GNOME_CALLS_PATH = '/org/gnome/Calls';
const GNOME_CALL_IFACE = 'org.gnome.Calls.Call';
const RECORDS_DB = 'records.db';

const NM_DEVICE_TYPE_MODEM = 8;
const NM_DEVICE_ACTIVATED = 100;
const NM_ACTIVE_ACTIVATED = 2;

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
const percent = (fraction: number) => Math.round(fraction * 100);

// ── the torch ────────────────────────────────────────────────────────────────────────────────────

export interface Torch {
  readonly name: string;
  /** The brightness to light it at: a quarter of its range, never below the hwdb's floor. */
  readonly level: number;
}

function readText(path: string): string | null {
  try {
    return readFileSync(path, 'utf8').trim();
  } catch {
    return null;
  }
}

/** The LED the kernel names for the job (`devicename:colour:torch`, or `:flash`), as the shell's tile finds it. */
export function findTorch(ctx: DeviceContext): Torch | null {
  let names: string[];
  try {
    names = readdirSync(ctx.ledsDir).sort();
  } catch {
    return null;
  }
  for (const fn of ['torch', 'flash']) {
    for (const led of names) {
      if (led.slice(led.lastIndexOf(':') + 1) !== fn || !led.includes(':')) continue;
      const max = Number.parseInt(readText(join(ctx.ledsDir, led, 'max_brightness')) ?? '', 10);
      if (!(max > 0)) continue;
      const hwdb = readText(join(ctx.udevDir, `+leds:${led}`)) ?? '';
      const floor = /^E:GM_TORCH_MIN_BRIGHTNESS=(\d+)$/m.exec(hwdb);
      const min = floor ? Math.max(1, Number.parseInt(floor[1]!, 10)) : 1;
      return { name: led, level: Math.min(max, Math.max(min, Math.round(max * 0.25))) };
    }
  }
  return null;
}

export function torchIsOn(ctx: DeviceContext, torch: Torch): boolean {
  return Number.parseInt(readText(join(ctx.ledsDir, torch.name, 'brightness')) ?? '0', 10) > 0;
}

export async function setTorch(ctx: DeviceContext, on: boolean): Promise<{ was: boolean }> {
  const torch = findTorch(ctx);
  if (!torch) throw new DeviceError('This phone has no flashlight.');
  const was = torchIsOn(ctx, torch);
  try {
    // logind lets the active session set its seat's LEDs.
    await ctx.bus.call({
      ...LOGIND,
      method: 'SetBrightness',
      signature: '(ssu)',
      args: ['leds', torch.name, on ? torch.level : 0],
    });
  } catch (error) {
    throw new DeviceError(`The flashlight could not be turned ${on ? 'on' : 'off'}: ${message(error)}`);
  }
  return { was };
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// ── Do Not Disturb, airplane mode, mobile data, battery saver ────────────────────────────────────

export const SWITCHES = ['do_not_disturb', 'airplane_mode', 'mobile_data', 'battery_saver'] as const;
export type SwitchKey = (typeof SWITCHES)[number];

const SWITCH_NAMES: Record<SwitchKey, string> = {
  do_not_disturb: 'Do Not Disturb',
  airplane_mode: 'Airplane mode',
  mobile_data: 'Mobile data',
  battery_saver: 'Battery saver',
};

export function switchName(key: SwitchKey): string {
  return SWITCH_NAMES[key];
}

async function modemDevice(ctx: DeviceContext): Promise<string | null> {
  const [devices] = await ctx.bus.call({ ...NM, method: 'GetDevices' });
  for (const path of (devices ?? []) as string[]) {
    const type = await getProperty(ctx.bus, { ...NM, path, iface: `${NM.iface}.Device` }, 'DeviceType');
    if (type === NM_DEVICE_TYPE_MODEM) return path;
  }
  return null;
}

export async function getSwitch(ctx: DeviceContext, key: SwitchKey): Promise<boolean> {
  try {
    switch (key) {
      case 'do_not_disturb': {
        const banners = ctx.settings.getBoolean('org.gnome.desktop.notifications', 'show-banners');
        if (banners === null) break;
        return !banners;
      }
      case 'airplane_mode':
        return (await getProperty(ctx.bus, RFKILL, 'AirplaneMode')) === true;
      case 'mobile_data': {
        const modem = await modemDevice(ctx);
        if (!modem) throw new DeviceError('This phone has no mobile data: there is no modem.');
        const wwan = await getProperty(ctx.bus, NM, 'WwanEnabled');
        const state = await getProperty(
          ctx.bus,
          { ...NM, path: modem, iface: `${NM.iface}.Device` },
          'State',
        );
        return wwan === true && state === NM_DEVICE_ACTIVATED;
      }
      case 'battery_saver':
        return (await getProperty(ctx.bus, PPD, 'ActiveProfile')) === 'power-saver';
    }
  } catch (error) {
    if (error instanceof DeviceError && key === 'mobile_data') throw error;
    throw new DeviceError(`${SWITCH_NAMES[key]} cannot be read on this phone: ${message(error)}`);
  }
  throw new DeviceError(`${SWITCH_NAMES[key]} cannot be read on this phone.`);
}

export async function setSwitch(ctx: DeviceContext, key: SwitchKey, on: boolean): Promise<void> {
  try {
    switch (key) {
      case 'do_not_disturb':
        if (!ctx.settings.setBoolean('org.gnome.desktop.notifications', 'show-banners', !on)) {
          throw new DeviceError('the notification settings are not on this phone');
        }
        return;
      case 'airplane_mode':
        await setProperty(ctx.bus, RFKILL, 'AirplaneMode', 'b', on);
        return;
      case 'mobile_data': {
        const modem = await modemDevice(ctx);
        if (!modem) throw new DeviceError('there is no modem');
        if (!on) {
          await ctx.bus.call({ ...NM, path: modem, iface: `${NM.iface}.Device`, method: 'Disconnect' });
          return;
        }
        // The radio on, then its connection up: NetworkManager picks the modem's own ("/").
        await setProperty(ctx.bus, NM, 'WwanEnabled', 'b', true);
        await ctx.bus.call({
          ...NM,
          method: 'ActivateConnection',
          signature: '(ooo)',
          args: ['/', modem, '/'],
        });
        return;
      }
      case 'battery_saver':
        await setProperty(ctx.bus, PPD, 'ActiveProfile', 's', on ? 'power-saver' : 'balanced');
        return;
    }
  } catch (error) {
    throw new DeviceError(`${SWITCH_NAMES[key]} could not be turned ${on ? 'on' : 'off'}: ${message(error)}`);
  }
}

// ── volumes and brightness ───────────────────────────────────────────────────────────────────────

export const STREAMS = ['media', 'ring', 'alarm'] as const;
export type Stream = (typeof STREAMS)[number];

const APP_STREAMS = {
  ring: { schema: 'vibeos.Dialer', key: 'ring-volume', app: 'Phone' },
  alarm: { schema: 'vibeos.Clock', key: 'alarm-volume', app: 'Clock' },
} as const;

/** How far "up" and "down" move a stream, in percent: the apps' own seven steps, and ten for the media volume. */
export function streamStep(stream: Stream): number {
  return stream === 'media' ? 10 : 14;
}

const SINK = '@DEFAULT_AUDIO_SINK@';

export async function getVolume(
  ctx: DeviceContext,
  stream: Stream,
): Promise<{ level: number; muted: boolean }> {
  if (stream !== 'media') {
    const app = APP_STREAMS[stream];
    const value = ctx.settings.getDouble(app.schema, app.key);
    if (value === null)
      throw new DeviceError(
        `The ${stream} volume is the ${app.app} app's, and that app is not on this phone.`,
      );
    return { level: percent(value), muted: false };
  }
  const answer = await ctx.exec.run([ctx.wpctl, 'get-volume', SINK]).catch((error: unknown) => {
    throw new DeviceError(`The sound server cannot be reached: ${message(error)}`);
  });
  const parsed = /Volume:\s*([0-9.]+)(\s*\[MUTED\])?/.exec(answer.stdout);
  if (answer.status !== 0 || !parsed) throw new DeviceError('The sound server cannot be reached.');
  return { level: percent(Number.parseFloat(parsed[1]!)), muted: parsed[2] !== undefined };
}

export async function setVolume(
  ctx: DeviceContext,
  stream: Stream,
  level: number,
  muted: boolean,
): Promise<void> {
  const value = clamp(Math.round(level), 0, 100);
  if (stream !== 'media') {
    const app = APP_STREAMS[stream];
    if (!ctx.settings.setDouble(app.schema, app.key, value / 100)) {
      throw new DeviceError(`The ${stream} volume could not be changed.`);
    }
    return;
  }
  const steps = [
    [ctx.wpctl, 'set-volume', SINK, (value / 100).toFixed(2)],
    [ctx.wpctl, 'set-mute', SINK, muted ? '1' : '0'],
  ];
  for (const argv of steps) {
    const answer = await ctx.exec.run(argv).catch((error: unknown) => {
      throw new DeviceError(`The media volume could not be changed: ${message(error)}`);
    });
    if (answer.status !== 0) throw new DeviceError('The media volume could not be changed.');
  }
}

/** The screen's brightness, 0 to 100. The shell reports a negative value when it cannot change it. */
export async function getBrightness(ctx: DeviceContext): Promise<number> {
  let value: unknown;
  try {
    value = await getProperty(ctx.bus, SHELL, 'Brightness');
  } catch {
    value = undefined;
  }
  if (typeof value !== 'number' || value < 0) {
    throw new DeviceError('The brightness cannot be changed from here on this phone.');
  }
  return percent(value);
}

export async function setBrightness(ctx: DeviceContext, level: number): Promise<void> {
  try {
    await setProperty(ctx.bus, SHELL, 'Brightness', 'd', clamp(Math.round(level), 0, 100) / 100);
  } catch (error) {
    throw new DeviceError(`The brightness could not be changed: ${message(error)}`);
  }
}

// ── the battery ──────────────────────────────────────────────────────────────────────────────────

export interface Battery {
  percent: number;
  charging: boolean;
  full: boolean;
  /** Seconds, when UPower knows. */
  secondsToFull?: number;
  secondsToEmpty?: number;
}

export async function getBattery(ctx: DeviceContext): Promise<Battery> {
  let props: Record<string, unknown>;
  try {
    props = await getAllProperties(ctx.bus, UPOWER);
  } catch (error) {
    throw new DeviceError(`The battery cannot be read: ${message(error)}`);
  }
  if (props['IsPresent'] !== true) throw new DeviceError('This device has no battery.');
  // UPower: 1 charging, 2 discharging, 4 full, 5 pending charge.
  const state = Number(props['State']);
  const toFull = Number(props['TimeToFull'] ?? 0);
  const toEmpty = Number(props['TimeToEmpty'] ?? 0);
  return {
    percent: Math.round(Number(props['Percentage'])),
    charging: state === 1,
    full: state === 4,
    ...(state === 1 && toFull > 0 ? { secondsToFull: toFull } : {}),
    ...(state === 2 && toEmpty > 0 ? { secondsToEmpty: toEmpty } : {}),
  };
}

// ── Wi-Fi and Bluetooth ──────────────────────────────────────────────────────────────────────────

export const RADIOS = ['wifi', 'bluetooth'] as const;
export type Radio = (typeof RADIOS)[number];

export interface WifiState {
  on: boolean;
  connected: boolean;
  network?: string;
}

export async function getWifi(ctx: DeviceContext): Promise<WifiState> {
  let on: boolean;
  let active: string[];
  try {
    on = (await getProperty(ctx.bus, NM, 'WirelessEnabled')) === true;
    active = ((await getProperty(ctx.bus, NM, 'ActiveConnections')) ?? []) as string[];
  } catch (error) {
    throw new DeviceError(`NetworkManager does not answer: ${message(error)}`);
  }
  for (const path of active) {
    const target = { ...NM, path, iface: `${NM.iface}.Connection.Active` };
    try {
      const type = await getProperty(ctx.bus, target, 'Type');
      const state = await getProperty(ctx.bus, target, 'State');
      if (type === '802-11-wireless' && state === NM_ACTIVE_ACTIVATED) {
        return { on, connected: true, network: String(await getProperty(ctx.bus, target, 'Id')) };
      }
    } catch {
      // A connection that vanished between the two calls is not an error.
    }
  }
  return { on, connected: false };
}

export interface BluetoothState {
  on: boolean;
  /** Names of the devices connected now. */
  connected: string[];
}

interface Adapter {
  path: string;
  powered: boolean;
}

type ManagedObjects = Record<string, Record<string, Record<string, unknown>>>;

async function bluezObjects(ctx: DeviceContext): Promise<ManagedObjects> {
  try {
    const [objects] = await ctx.bus.call({
      bus: 'system',
      name: BLUEZ_NAME,
      path: '/',
      iface: 'org.freedesktop.DBus.ObjectManager',
      method: 'GetManagedObjects',
    });
    return (objects ?? {}) as ManagedObjects;
  } catch (error) {
    throw new DeviceError(`Bluetooth does not answer: ${message(error)}`);
  }
}

function firstAdapter(objects: ManagedObjects): Adapter | null {
  for (const path of Object.keys(objects).sort()) {
    const adapter = objects[path]?.['org.bluez.Adapter1'];
    if (adapter) return { path, powered: adapter['Powered'] === true };
  }
  return null;
}

export async function getBluetooth(ctx: DeviceContext): Promise<BluetoothState> {
  const objects = await bluezObjects(ctx);
  const adapter = firstAdapter(objects);
  if (!adapter) throw new DeviceError('This phone has no Bluetooth.');
  const connected: string[] = [];
  for (const path of Object.keys(objects).sort()) {
    const device = objects[path]?.['org.bluez.Device1'];
    if (device && device['Connected'] === true)
      connected.push(String(device['Alias'] ?? device['Name'] ?? path));
  }
  return { on: adapter.powered, connected };
}

export async function setRadio(ctx: DeviceContext, radio: Radio, on: boolean): Promise<void> {
  if (radio === 'wifi') {
    try {
      await setProperty(ctx.bus, NM, 'WirelessEnabled', 'b', on);
    } catch (error) {
      throw new DeviceError(`Wi-Fi could not be turned ${on ? 'on' : 'off'}: ${message(error)}`);
    }
    return;
  }
  const adapter = firstAdapter(await bluezObjects(ctx));
  if (!adapter) throw new DeviceError('This phone has no Bluetooth that can be turned on.');
  try {
    await setProperty(
      ctx.bus,
      { bus: 'system', name: BLUEZ_NAME, path: adapter.path, iface: 'org.bluez.Adapter1' },
      'Powered',
      'b',
      on,
    );
  } catch (error) {
    throw new DeviceError(
      `Bluetooth could not be turned ${on ? 'on' : 'off'}: ${message(error)}` +
        (on ? ' (it stays blocked while airplane mode is on)' : ''),
    );
  }
}

// ── the mobile network ───────────────────────────────────────────────────────────────────────────

/** The mobile network's facts, as Vibe's `get_mobile_network` answers them. */
export interface MobileNetworkFacts {
  /** Whether a SIM is in the modem: the SIM object itself is never read, it carries the IMSI and the ICCID. */
  readonly sim: boolean;
  /** MMModemState in words. */
  readonly state: string;
  readonly operator?: string;
  readonly signal_bars?: number;
  readonly signal_bars_of?: number;
  readonly signal_percent?: number;
  readonly network_type?: string;
  readonly roaming?: boolean;
  /** Only when NetworkManager answers: whether it keeps the mobile data on. */
  readonly mobile_data_on?: boolean;
  /** MMModemState 11: the modem is connected, traffic can flow. */
  readonly data_connected: boolean;
}

/** Either the facts, or `modem: false` with a note: Vibe answers in-band, not by error. */
export type MobileNetwork = { readonly modem: false; readonly note: string } | MobileNetworkFacts;

/** MMModemAccessTechnology: 5G NR, LTE, the UMTS family, the GSM family. */
function generation(tech: number): string | null {
  if (tech & (1 << 15)) return '5G';
  if (tech & (1 << 14)) return '4G';
  if (tech & 0x3e0) return '3G';
  if (tech & 0x1e) return '2G';
  return null;
}

/** The signal as Android draws it: four bars, a quarter of the quality each. */
function bars(quality: number): number {
  return quality >= 75 ? 4 : quality >= 50 ? 3 : quality >= 25 ? 2 : quality > 0 ? 1 : 0;
}

/** MMModemState in words: -1 failed, 2 locked (the SIM's PIN), 3 disabled, 6 enabled, 7 searching,
 * 8 registered, 10 connecting, 11 connected. */
function stateText(state: number): string {
  if (state < 0) return 'failed';
  if (state === 2) return 'the SIM is locked (its PIN is needed)';
  if (state < 6) return 'off';
  if (state === 6) return 'on, but on no network';
  if (state === 7) return 'searching for a network';
  return 'on a network';
}

/** A property that is missing or of another type reads as 0, as `g_variant_lookup` leaves the default. */
function asNumber(value: unknown): number {
  return typeof value === 'number' ? value : 0;
}

export async function getMobileNetwork(ctx: DeviceContext): Promise<MobileNetwork> {
  // Vibe answers in-band, not by error: a ModemManager that does not answer becomes a note.
  let objects: ManagedObjects;
  try {
    const [reply] = await ctx.bus.call({
      bus: 'system',
      name: MM_NAME,
      path: '/org/freedesktop/ModemManager1',
      iface: 'org.freedesktop.DBus.ObjectManager',
      method: 'GetManagedObjects',
    });
    objects = (reply ?? {}) as ManagedObjects;
  } catch {
    return { modem: false, note: 'The mobile network cannot be read: ModemManager does not answer.' };
  }
  // Only the keys below are read out of the reply: it also carries what names the phone and the SIM
  // (the IMEI, the IMSI, the number), and none of that may reach the answer.
  let modem: Record<string, unknown> | undefined;
  let gpp: Record<string, unknown> | undefined;
  for (const path of Object.keys(objects)) {
    modem = objects[path]?.[MM_MODEM];
    if (modem) {
      gpp = objects[path]?.[MM_MODEM3GPP];
      break;
    }
  }
  if (!modem) return { modem: false, note: 'This device has no mobile network: it has no modem.' };
  const opName = gpp?.['OperatorName'];
  const signal = modem['SignalQuality'];
  const state = asNumber(modem['State']);
  const tech = asNumber(modem['AccessTechnologies']);
  const registration = asNumber(gpp?.['RegistrationState']);
  const quality = asNumber(Array.isArray(signal) ? signal[0] : undefined);
  let wwan: boolean | null = null;
  try {
    wwan = (await getProperty(ctx.bus, NM, 'WwanEnabled')) === true;
  } catch {
    // A NetworkManager that does not answer leaves the field out, as in Vibe.
  }
  const registered = state >= 8;
  const type = generation(tech);
  return {
    sim: typeof modem['Sim'] === 'string' && modem['Sim'] !== '/',
    state: stateText(state),
    ...(typeof opName === 'string' && opName !== '' && registered ? { operator: opName } : {}),
    ...(registered
      ? {
          signal_bars: bars(quality),
          signal_bars_of: 4,
          signal_percent: quality,
          ...(type ? { network_type: type } : {}),
          // MMModem3gppRegistrationState: roaming, roaming SMS only, roaming CSFB not preferred.
          roaming: registration === 5 || registration === 7 || registration === 10,
        }
      : {}),
    ...(wwan === null ? {} : { mobile_data_on: wwan }),
    data_connected: state === 11,
  };
}

// ── alarms ───────────────────────────────────────────────────────────────────────────────────────

const DAY_NAMES = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'] as const;

export interface Alarm {
  /** The id `device_alarm_delete` takes, a string whether the phone numbers its alarms or not. */
  id: string;
  hour: number;
  minute: number;
  days: number;
  time: string;
  repeats: string;
  on: boolean;
  label?: string;
}

/** The Clock service's day mask (Monday is bit 0) in words. */
export function daysText(days: number): string {
  if (days === 0) return 'once';
  if (days === 0x7f) return 'every day';
  if (days === 0x1f) return 'on weekdays';
  if (days === 0x60) return 'at weekends';
  const names = DAY_NAMES.filter((_, index) => days & (1 << index)).map(
    (name) => name[0]!.toUpperCase() + name.slice(1),
  );
  return `on ${names.join(', ')}`;
}

/** Day names ("mon", "Tuesday"), "weekdays" and "daily" as the Clock service's mask. */
export function parseDays(values: readonly string[]): number {
  let mask = 0;
  for (const raw of values) {
    const value = raw.trim().toLowerCase();
    const index = DAY_NAMES.findIndex((name) => value.length >= 3 && name.startsWith(value));
    if (index >= 0) mask |= 1 << index;
    else if (value === 'weekdays') mask |= 0x1f;
    else if (value === 'weekends') mask |= 0x60;
    else if (value === 'daily' || value === 'every day') mask |= 0x7f;
    else throw new DeviceError(`"${raw}" is not a day: use monday to sunday, weekdays, weekends or daily.`);
  }
  return mask;
}

export function parseTime(text: string): { hour: number; minute: number } {
  const found = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(text.trim());
  if (!found) throw new DeviceError('The time is missing or not HH:MM (24 hours): ask the person when.');
  return { hour: Number(found[1]), minute: Number(found[2]) };
}

const pad = (n: number) => String(n).padStart(2, '0');

/** GNOME Clocks, the desktop's clock app: where a phone without the Clock service keeps its alarms. */
const CLOCKS = { schema: 'org.gnome.clocks', key: 'alarms', app: 'org.gnome.clocks' };

/** Whether a service owns its bus name right now. A bus that cannot be asked counts as no owner. */
async function serviceRunning(bus: DeviceBus, name: string): Promise<boolean> {
  try {
    const [owner] = await bus.call({ ...DBUS, method: 'NameHasOwner', signature: '(s)', args: [name] });
    return owner === true;
  } catch {
    return false;
  }
}

async function alarmBackend(ctx: DeviceContext): Promise<'vibeos' | 'clocks'> {
  if (await serviceRunning(ctx.bus, CLOCK.name)) return 'vibeos';
  if (ctx.settings.has(CLOCKS.schema)) return 'clocks';
  throw new DeviceError('This phone has no alarms: neither the Clock service nor GNOME Clocks is there.');
}

/** The day mask (Monday bit 0) as the ISO day numbers GNOME Clocks stores, Monday 1 to Sunday 7. */
function isoDays(days: number): number[] {
  const iso: number[] = [];
  for (let index = 0; index < 7; index++) if (days & (1 << index)) iso.push(index + 1);
  return iso;
}

/** A fresh alarm id: unique without a library, and a string as GNOME Clocks keeps its ids. */
const freshAlarmId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

/** GNOME Clocks never reloads its alarm list while it runs and overwrites it on save, so writes wait. */
async function requireClocksClosed(ctx: DeviceContext): Promise<void> {
  if (await serviceRunning(ctx.bus, CLOCKS.app))
    throw new DeviceError(
      'GNOME Clocks is running and would overwrite the change: ask the person to close it first.',
    );
}

/** The stored alarm dicts, as GNOME Clocks keeps them in its `alarms` key. */
function clocksRows(ctx: DeviceContext): Record<string, Typed>[] {
  const rows = ctx.settings.getDicts(CLOCKS.schema, CLOCKS.key);
  if (rows === null) throw new DeviceError('This GNOME Clocks keeps its alarms somewhere else.');
  return rows;
}

/** One stored GNOME Clocks alarm as the tool sees it, or null when Clocks itself would drop it. */
function clocksAlarm(row: Record<string, Typed>): Alarm | null {
  const id = row['id']?.value;
  const hour = row['hour']?.value;
  const minute = row['minute']?.value;
  if (typeof id !== 'string' || typeof hour !== 'number' || typeof minute !== 'number') return null;
  let days = 0;
  const stored = row['days']?.value;
  if (Array.isArray(stored))
    for (const iso of stored) {
      const index = Number(iso) - 1;
      if (Number.isInteger(index) && index >= 0 && index < 7) days |= 1 << index;
    }
  const ringTime = row['ring_time']?.value;
  const active = row['active']?.value;
  const label = row['name']?.value;
  return {
    id,
    hour,
    minute,
    days,
    time: `${pad(hour)}:${pad(minute)}`,
    repeats: daysText(days),
    on: (typeof ringTime === 'string' && ringTime !== '') || active === true,
    ...(typeof label === 'string' && label !== '' ? { label } : {}),
  };
}

export async function listAlarms(ctx: DeviceContext): Promise<Alarm[]> {
  if ((await alarmBackend(ctx)) === 'vibeos') return listServiceAlarms(ctx);
  return clocksRows(ctx)
    .map(clocksAlarm)
    .filter((alarm): alarm is Alarm => alarm !== null);
}

async function listServiceAlarms(ctx: DeviceContext): Promise<Alarm[]> {
  let list: Record<string, unknown>[];
  try {
    [list = []] = (await ctx.bus.call({ ...CLOCK, method: 'GetAlarms' })) as [Record<string, unknown>[]?];
  } catch (error) {
    throw new DeviceError(`The Clock does not answer: ${message(error)}`);
  }
  return list.map((alarm) => ({
    id: String(alarm['id']),
    hour: Number(alarm['hour']),
    minute: Number(alarm['minute']),
    days: Number(alarm['days'] ?? 0),
    time: `${pad(Number(alarm['hour']))}:${pad(Number(alarm['minute']))}`,
    repeats: daysText(Number(alarm['days'] ?? 0)),
    on: alarm['enabled'] === true,
    ...(typeof alarm['label'] === 'string' && alarm['label'] !== '' ? { label: alarm['label'] } : {}),
  }));
}

export async function addAlarm(
  ctx: DeviceContext,
  alarm: { hour: number; minute: number; days: number; label: string },
): Promise<string> {
  if ((await alarmBackend(ctx)) === 'vibeos') return addServiceAlarm(ctx, alarm);
  await requireClocksClosed(ctx);
  const rows = clocksRows(ctx);
  const id = freshAlarmId();
  rows.push({
    name: typed('s', alarm.label),
    id: typed('s', id),
    hour: typed('i', alarm.hour),
    minute: typed('i', alarm.minute),
    // No ring_time: Clocks recomputes it when it loads, so the alarm rings instead of sitting still.
    active: typed('b', true),
    days: typed('ai', isoDays(alarm.days)),
  });
  if (!ctx.settings.setDicts(CLOCKS.schema, CLOCKS.key, rows))
    throw new DeviceError('The alarm could not be stored in GNOME Clocks.');
  return id;
}

async function addServiceAlarm(
  ctx: DeviceContext,
  alarm: { hour: number; minute: number; days: number; label: string },
): Promise<string> {
  try {
    const [id] = await ctx.bus.call({
      ...CLOCK,
      method: 'AddAlarm',
      signature: '(a{sv})',
      args: [
        {
          hour: typed('i', alarm.hour),
          minute: typed('i', alarm.minute),
          days: typed('u', alarm.days),
          enabled: typed('b', true),
          label: typed('s', alarm.label),
        },
      ],
    });
    return String(id);
  } catch (error) {
    throw new DeviceError(`The alarm could not be set: ${message(error)}`);
  }
}

export async function deleteAlarm(ctx: DeviceContext, id: string): Promise<void> {
  if ((await alarmBackend(ctx)) === 'vibeos') return deleteServiceAlarm(ctx, id);
  await requireClocksClosed(ctx);
  const rows = clocksRows(ctx);
  const kept = rows.filter((row) => row['id']?.value !== id);
  if (kept.length === rows.length) throw new DeviceError(`There is no alarm with id ${id}.`);
  if (!ctx.settings.setDicts(CLOCKS.schema, CLOCKS.key, kept))
    throw new DeviceError('The alarm could not be deleted from GNOME Clocks.');
}

async function deleteServiceAlarm(ctx: DeviceContext, id: string): Promise<void> {
  try {
    await ctx.bus.call({ ...CLOCK, method: 'DeleteAlarm', signature: '(u)', args: [Number(id)] });
  } catch (error) {
    throw new DeviceError(`The alarm could not be deleted: ${message(error)}`);
  }
}

// ── calls: the history and the live call ──────────────────────────────────────────────────────────

/** One call from the history: which way, whether it was missed, who, when, and how long. */
export interface CallRecord {
  readonly direction: 'in' | 'out';
  readonly missed: boolean;
  /** How the call ended, when the source says more than "missed" or "answered". */
  readonly kind?: 'voicemail' | 'rejected' | 'blocked' | 'answered-externally';
  /** The other party's number, or null when they withheld it or the source keeps none. */
  readonly number: string | null;
  /** The other party's contact name, or null when the source does not keep one. */
  readonly name: string | null;
  /** When the call started, in Unix milliseconds. */
  readonly start: number;
  /** How long the call was connected, in seconds; a call never answered has none. */
  readonly duration_seconds: number | null;
}

/** One live call. The states are named, not numbered; `calls[0]` is the call the person means. */
export interface LiveCall {
  readonly state:
    | 'active'
    | 'ringing'
    | 'held'
    | 'waiting'
    | 'dialing'
    | 'connecting'
    | 'disconnecting'
    | 'unknown';
  /** Null when the source cannot say which way the call goes. */
  readonly direction: 'in' | 'out' | null;
  readonly number: string | null;
  readonly name: string | null;
  /** How long the call is already connected, in seconds; null while it is not connected yet. */
  readonly duration_seconds: number | null;
}

/** Either the history with its source, or `source: 'none'` with a note: in-band, not an error. */
export type CallHistory =
  | { readonly source: 'vibeos' | 'gnome'; readonly calls: CallRecord[] }
  | { readonly source: 'none'; readonly calls: []; readonly note: string };

/** Either the live calls with their source, or `source: 'none'` with a note: in-band, not an error. */
export type CurrentCall =
  | { readonly source: 'vibeos' | 'gnome'; readonly calls: LiveCall[] }
  | { readonly source: 'none'; readonly calls: []; readonly note: string };

/** VibeOS's presentation (`call-types.h`): only ALLOWED carries the other party's number. */
const VIBEOS_PRESENTATION_ALLOWED = 1;

/** VibeOS's log types (`call-types.h`), as the tool reads each history row. */
const VIBEOS_CALL_KINDS: Record<
  number,
  { direction: 'in' | 'out'; missed: boolean; kind?: CallRecord['kind'] }
> = {
  1: { direction: 'in', missed: false },
  2: { direction: 'out', missed: false },
  3: { direction: 'in', missed: true },
  4: { direction: 'in', missed: true, kind: 'voicemail' },
  5: { direction: 'in', missed: true, kind: 'rejected' },
  6: { direction: 'in', missed: true, kind: 'blocked' },
  7: { direction: 'in', missed: false, kind: 'answered-externally' },
};

/** VibeOS's call states (`call-types.h`), as the tool names them; DISCONNECTED (7) never appears. */
const VIBEOS_CALL_STATES: Record<number, LiveCall['state']> = {
  0: 'connecting',
  1: 'dialing',
  2: 'ringing',
  3: 'waiting',
  4: 'active',
  5: 'held',
  6: 'disconnecting',
};

/** GNOME Calls' call states, as the tool names them; DISCONNECTED (6) never appears. */
const GNOME_CALL_STATES: Record<number, LiveCall['state']> = {
  0: 'unknown',
  1: 'active',
  2: 'held',
  3: 'dialing',
  4: 'dialing',
  5: 'ringing',
};

/** Which live call the person means: the active one first, then the ringing one, and so on. */
const LIVE_CALL_RANK: Record<LiveCall['state'], number> = {
  active: 0,
  ringing: 1,
  waiting: 2,
  held: 3,
  dialing: 4,
  connecting: 5,
  disconnecting: 6,
  unknown: 7,
};

/** One VibeOS history row as the tool sees it; a row with an unknown type is dropped. */
function vibeosCallRecord(row: Record<string, unknown>): CallRecord | null {
  const kind = VIBEOS_CALL_KINDS[Number(row['type'])];
  if (kind === undefined) return null;
  const number = row['number'];
  const duration = Number(row['duration']);
  return {
    direction: kind.direction,
    missed: kind.missed,
    ...(kind.kind !== undefined ? { kind: kind.kind } : {}),
    number:
      Number(row['presentation']) === VIBEOS_PRESENTATION_ALLOWED &&
      typeof number === 'string' &&
      number !== ''
        ? number
        : null,
    // The Dialer's log has no contact names, only numbers.
    name: null,
    start: Number(row['date']),
    duration_seconds: kind.missed ? null : Math.max(0, Number.isFinite(duration) ? duration : 0),
  };
}

async function listVibeosCalls(ctx: DeviceContext, limit: number): Promise<CallRecord[]> {
  let rows: Record<string, unknown>[];
  try {
    [rows = []] = (await ctx.bus.call({ ...DIALER, method: 'GetCallLog' })) as [Record<string, unknown>[]?];
  } catch (error) {
    throw new DeviceError(`The Dialer does not answer: ${message(error)}`);
  }
  // GetCallLog answers newest first and caps itself, so the newest `limit` rows come first.
  return rows
    .slice(0, limit)
    .map(vibeosCallRecord)
    .filter((call): call is CallRecord => call !== null);
}

/** One VibeOS live call as the tool sees it; a call already disconnected is dropped. */
function vibeosLiveCall(ctx: DeviceContext, row: Record<string, unknown>): LiveCall | null {
  const state = VIBEOS_CALL_STATES[Number(row['state'])];
  if (state === undefined) return null;
  const direction = Number(row['direction']);
  const number = row['number'];
  const connected = Number(row['connected']);
  return {
    state,
    direction: direction === 1 ? 'in' : direction === 2 ? 'out' : null,
    number:
      Number(row['presentation']) === VIBEOS_PRESENTATION_ALLOWED &&
      typeof number === 'string' &&
      number !== ''
        ? number
        : null,
    // The Dialer tells no contact names for its live calls either.
    name: null,
    // Only a connected call runs, and `connected` is the moment it connected, in Unix milliseconds.
    duration_seconds:
      (state === 'active' || state === 'held') && connected > 0
        ? Math.max(0, Math.round((ctx.now().getTime() - connected) / 1000))
        : null,
  };
}

async function listVibeosLiveCalls(ctx: DeviceContext): Promise<LiveCall[]> {
  let rows: unknown;
  try {
    rows = await getProperty(ctx.bus, DIALER, 'Calls');
  } catch (error) {
    throw new DeviceError(`The Dialer does not answer: ${message(error)}`);
  }
  if (!Array.isArray(rows)) throw new DeviceError('The Dialer did not answer with its calls.');
  return (rows as Record<string, unknown>[])
    .map((row) => vibeosLiveCall(ctx, row))
    .filter((call): call is LiveCall => call !== null)
    .sort((one, two) => LIVE_CALL_RANK[one.state] - LIVE_CALL_RANK[two.state]);
}

/** One GNOME Calls history row as the tool sees it; a row without a start is dropped. */
function gnomeCallRecord(row: Record<string, unknown>): CallRecord | null {
  const start = Date.parse(String(row['start'] ?? ''));
  if (Number.isNaN(start)) return null;
  const inbound = row['inbound'] === 1;
  const answered = Date.parse(String(row['answered'] ?? ''));
  const end = Date.parse(String(row['end'] ?? ''));
  const target = row['target'];
  return {
    direction: inbound ? 'in' : 'out',
    // "Missed" is an inbound call nobody answered; an unanswered outgoing call was not missed by the person.
    missed: inbound && Number.isNaN(answered),
    number: typeof target === 'string' && target !== '' ? target : null,
    // GNOME Calls keeps no names in its records, so the number is all the history knows.
    name: null,
    start,
    duration_seconds:
      !Number.isNaN(answered) && !Number.isNaN(end) && end >= answered
        ? Math.round((end - answered) / 1000)
        : null,
  };
}

/** GNOME Calls' history, read from the records database it keeps. Read-only, never written to. */
function listGnomeRecords(ctx: DeviceContext, limit: number): CallRecord[] {
  // The database belongs to GNOME Calls: a second writer could corrupt it, so it is only read.
  const db = new DatabaseSync(join(ctx.callsRecordDir, RECORDS_DB), { readOnly: true });
  try {
    const rows = db
      .prepare('SELECT target, inbound, start, answered, "end" FROM calls ORDER BY start DESC LIMIT ?')
      .all(limit) as Record<string, unknown>[];
    return rows.map(gnomeCallRecord).filter((call): call is CallRecord => call !== null);
  } finally {
    db.close();
  }
}

/** One GNOME Calls live call as the tool sees it; a call already disconnected is dropped. */
function gnomeLiveCall(row: Record<string, unknown>): LiveCall | null {
  const state = GNOME_CALL_STATES[Number(row['State'])];
  if (state === undefined) return null;
  const id = row['Id'];
  const name = row['DisplayName'];
  return {
    state,
    direction: row['Inbound'] === true ? 'in' : row['Inbound'] === false ? 'out' : null,
    number: typeof id === 'string' && id !== '' ? id : null,
    name: typeof name === 'string' && name !== '' ? name : null,
    // GNOME Calls tells no durations, so how long the call already runs stays unsaid.
    duration_seconds: null,
  };
}

/** GNOME Calls' live calls, from the ObjectManager it exports on the session bus. */
async function listGnomeLiveCalls(ctx: DeviceContext): Promise<LiveCall[]> {
  // GJS unpacks `a{oa{sa{sv}}}` as an object keyed by object path, like ModemManager's answer.
  let managed: Record<string, Record<string, Record<string, unknown>>>;
  try {
    [managed = {}] = (await ctx.bus.call({
      bus: 'session',
      name: GNOME_CALLS_NAME,
      path: GNOME_CALLS_PATH,
      iface: 'org.freedesktop.DBus.ObjectManager',
      method: 'GetManagedObjects',
    })) as [Record<string, Record<string, Record<string, unknown>>>?];
  } catch (error) {
    throw new DeviceError(`GNOME Calls does not answer: ${message(error)}`);
  }
  return Object.values(managed)
    .map((ifaces) => ifaces[GNOME_CALL_IFACE])
    .filter((call): call is Record<string, unknown> => call !== undefined)
    .map(gnomeLiveCall)
    .filter((call): call is LiveCall => call !== null)
    .sort((one, two) => LIVE_CALL_RANK[one.state] - LIVE_CALL_RANK[two.state]);
}

/** Where the history comes from: the Dialer service first, then GNOME Calls' own records. */
async function callHistoryBackend(ctx: DeviceContext): Promise<'vibeos' | 'gnome' | 'none'> {
  if (await serviceRunning(ctx.bus, DIALER.name)) return 'vibeos';
  if (existsSync(join(ctx.callsRecordDir, RECORDS_DB))) return 'gnome';
  return 'none';
}

/** Where the live call comes from: the Dialer service first, then GNOME Calls on the session bus. */
async function currentCallBackend(ctx: DeviceContext): Promise<'vibeos' | 'gnome' | 'none'> {
  if (await serviceRunning(ctx.bus, DIALER.name)) return 'vibeos';
  if (await serviceRunning(ctx.bus, GNOME_CALLS_NAME)) return 'gnome';
  return 'none';
}

/** The newest `limit` calls, newest first, with where they came from. */
export async function getCallHistory(ctx: DeviceContext, limit: number): Promise<CallHistory> {
  const backend = await callHistoryBackend(ctx);
  if (backend === 'vibeos') return { source: 'vibeos', calls: await listVibeosCalls(ctx, limit) };
  if (backend === 'gnome') return { source: 'gnome', calls: listGnomeRecords(ctx, limit) };
  return {
    source: 'none',
    calls: [],
    note: 'This phone has no call history: neither the Dialer service nor GNOME Calls is there.',
  };
}

/** The live calls, the one the person means first, with where they came from. */
export async function getCurrentCall(ctx: DeviceContext): Promise<CurrentCall> {
  const backend = await currentCallBackend(ctx);
  if (backend === 'vibeos') return { source: 'vibeos', calls: await listVibeosLiveCalls(ctx) };
  if (backend === 'gnome') return { source: 'gnome', calls: await listGnomeLiveCalls(ctx) };
  return {
    source: 'none',
    calls: [],
    note: 'This phone has no call source: neither the Dialer service nor GNOME Calls is there.',
  };
}

// ── the simple reads: the clock, the disk, the screen ──────────────────────────────────────────────

const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] as const;

export interface Time {
  readonly time: string;
  readonly date: string;
  readonly weekday: string;
  readonly time_zone: string;
  readonly utc_offset: string;
}

/** The phone's clock as it would be said aloud: the local time and date, never shifted to UTC. */
export function getTime(ctx: DeviceContext): Time {
  const now = ctx.now();
  const minutes = -now.getTimezoneOffset();
  const sign = minutes >= 0 ? '+' : '-';
  const away = Math.abs(minutes);
  const utcOffset = `${sign}${pad(Math.trunc(away / 60))}:${pad(away % 60)}`;
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return {
    time: `${pad(now.getHours())}:${pad(now.getMinutes())}`,
    date: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`,
    weekday: WEEKDAYS[(now.getDay() + 6) % 7],
    time_zone: zone && !zone.startsWith('/') && !zone.startsWith(':') ? zone : utcOffset,
    utc_offset: utcOffset,
  };
}

export interface Storage {
  readonly free_gb: number | null;
  readonly total_gb: number | null;
  readonly used_percent: number | null;
}

const roundTenth = (value: number) => Math.trunc(value * 10 + 0.5) / 10;

/** Percent in use; an empty filesystem is 0, an unreadable side leaves the whole answer null. */
const storagePercent = (free?: number, total?: number): number | null => {
  if (free === undefined || total === undefined) return null;
  if (total === 0) return 0;
  return Math.trunc(((total - free) * 100) / total + 0.5);
};

/** The home filesystem's free and total space, in GB rounded to a tenth. No report means null. */
export function getStorage(ctx: DeviceContext): Storage {
  const filesystem = ctx.homeFilesystem?.();
  const free = filesystem?.free;
  const total = filesystem?.total;
  return {
    free_gb: free === undefined ? null : roundTenth(free / 1e9),
    total_gb: total === undefined ? null : roundTenth(total / 1e9),
    used_percent: storagePercent(free, total),
  };
}

/** The screen brightness as gnome-settings-daemon's Power service reports it, 0 to 100. */
export async function getScreenBrightness(ctx: DeviceContext): Promise<number> {
  const value = await getProperty(ctx.bus, POWER, 'Brightness');
  if (typeof value !== 'number') throw new DeviceError('The Power service did not answer with a brightness.');
  return clamp(value, 0, 100);
}
