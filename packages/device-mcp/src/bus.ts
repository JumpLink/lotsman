/**
 * The ports the device server talks to the phone through: a D-Bus call, a GSettings key, a command.
 *
 * Pure types and helpers, no `gi://`: the tools are written against these, the GJS implementations live
 * in `*.gjs.ts`, and the tests run the same tools against a private bus with mock services.
 */

export type BusName = 'session' | 'system';

/** A value that must travel as a D-Bus variant of this type (`v` positions: a property value, an `a{sv}` entry). */
export class Typed {
  readonly signature: string;
  readonly value: unknown;
  constructor(signature: string, value: unknown) {
    this.signature = signature;
    this.value = value;
  }
}

export function typed(signature: string, value: unknown): Typed {
  return new Typed(signature, value);
}

/** An object on a bus, without a method: what every call to it shares. */
export interface Target {
  readonly bus: BusName;
  readonly name: string;
  readonly path: string;
  readonly iface: string;
}

export interface Call extends Target {
  readonly method: string;
  /** GVariant type of the argument tuple, e.g. `(ss)`; omitted for a call without arguments. */
  readonly signature?: string;
  readonly args?: readonly unknown[];
}

/** One failed device operation, with a message fit for the model. `remote` is the D-Bus error name, if any. */
export class DeviceError extends Error {
  readonly remote: string | undefined;
  constructor(message: string, remote?: string) {
    super(message);
    this.name = 'DeviceError';
    this.remote = remote;
  }
}

export interface DeviceBus {
  /** The reply's children, unpacked (`(ao)` → `[string[]]`, `a{sv}` → an object). Rejects with {@link DeviceError}. */
  call(call: Call): Promise<unknown[]>;
}

const PROPERTIES = 'org.freedesktop.DBus.Properties';

export async function getProperty(bus: DeviceBus, target: Target, property: string): Promise<unknown> {
  const [value] = await bus.call({
    ...target,
    iface: PROPERTIES,
    method: 'Get',
    signature: '(ss)',
    args: [target.iface, property],
  });
  return value;
}

export async function getAllProperties(bus: DeviceBus, target: Target): Promise<Record<string, unknown>> {
  const [all] = await bus.call({
    ...target,
    iface: PROPERTIES,
    method: 'GetAll',
    signature: '(s)',
    args: [target.iface],
  });
  return (all ?? {}) as Record<string, unknown>;
}

/** `signature` is the property's own type (`b`, `s`, `d`), wrapped into the variant `Set` wants. */
export async function setProperty(
  bus: DeviceBus,
  target: Target,
  property: string,
  signature: string,
  value: unknown,
): Promise<void> {
  await bus.call({
    ...target,
    iface: PROPERTIES,
    method: 'Set',
    signature: '(ssv)',
    args: [target.iface, property, typed(signature, value)],
  });
}

/**
 * Settings the phone keeps in GSettings. `null`/`false`: the schema or key is not on this phone.
 *
 * A list-of-dicts value (`aa{sv}`) travels as rows whose every field is {@link Typed}, so a read can
 * be changed and written back without guessing a field's variant type.
 */
export interface DeviceSettings {
  /** Whether the schema is installed on this phone, whatever its keys. */
  has(schema: string): boolean;
  getBoolean(schema: string, key: string): boolean | null;
  setBoolean(schema: string, key: string, value: boolean): boolean;
  getDouble(schema: string, key: string): number | null;
  setDouble(schema: string, key: string, value: number): boolean;
  getDicts(schema: string, key: string): Record<string, Typed>[] | null;
  /** Replaces the whole list. False when the schema or key is missing or the write fails. */
  setDicts(schema: string, key: string, rows: readonly Record<string, Typed>[]): boolean;
}

/** Runs one program and answers with its exit status and standard output. Rejects when it cannot start. */
export interface Exec {
  run(argv: readonly string[]): Promise<{ status: number; stdout: string }>;
}

/** Free and total bytes of the home filesystem; `undefined` for a fact the filesystem does not report. */
export type HomeFilesystem = () => { free?: number; total?: number } | undefined;

export interface DeviceContext {
  readonly bus: DeviceBus;
  readonly settings: DeviceSettings;
  readonly exec: Exec;
  /** The kernel's LED class directory (`/sys/class/leds`). */
  readonly ledsDir: string;
  /** udev's database for LEDs (`/run/udev/data`), where the hwdb's torch floor lives. */
  readonly udevDir: string;
  /** Where GNOME Calls keeps its call history (`records.db`), when it is not the default. */
  readonly callsRecordDir: string;
  /** The PipeWire command for the media volume. */
  readonly wpctl: string;
  readonly now: () => Date;
  /** Free and total space of the home filesystem, when Gio can read them. */
  readonly homeFilesystem?: HomeFilesystem;
}
