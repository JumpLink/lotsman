/**
 * The real ports: GDBus for the buses, GSettings for the keys, `node:child_process` for `wpctl`.
 *
 * Each takes an optional address or schema source so a test points it at a private bus and a private
 * schema directory instead of the person's session. Without one the default session or system bus is used.
 */

import { execFile } from 'node:child_process';

import Gio from '@girs/gio-2.0';
import GLib from '@girs/glib-2.0';

import { DeviceError, Typed } from './bus.ts';
import type { BusName, Call, DeviceBus, DeviceSettings, Exec, HomeFilesystem } from './bus.ts';

const CALL_TIMEOUT_MS = 5000;

function failure(error: unknown): DeviceError {
  if (error instanceof GLib.Error) {
    const remote = Gio.DBusError.get_remote_error(error) ?? undefined;
    Gio.DBusError.strip_remote_error(error);
    return new DeviceError(error.message, remote);
  }
  return new DeviceError(error instanceof Error ? error.message : String(error));
}

/** `Typed` values become variants; everything else is passed on as it is. */
function toGVariantValue(value: unknown): unknown {
  if (value instanceof Typed) return new GLib.Variant(value.signature, toGVariantValue(value.value));
  if (value instanceof GLib.Variant) return value;
  if (Array.isArray(value)) return value.map(toGVariantValue);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, toGVariantValue(item)]));
  }
  return value;
}

export interface GioBusOptions {
  /** A bus address to connect to instead of the default bus of that name. */
  readonly addresses?: Partial<Record<BusName, string>>;
}

export function createGioBus(options: GioBusOptions = {}): DeviceBus {
  const connections = new Map<BusName, Promise<Gio.DBusConnection>>();

  const connect = (name: BusName): Promise<Gio.DBusConnection> =>
    new Promise((resolve, reject) => {
      const address = options.addresses?.[name];
      const finish = (get: () => Gio.DBusConnection) => {
        try {
          resolve(get());
        } catch (error) {
          reject(failure(error));
        }
      };
      if (address) {
        Gio.DBusConnection.new_for_address(
          address,
          Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT | Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION,
          null,
          null,
          (_source, result) => finish(() => Gio.DBusConnection.new_for_address_finish(result)),
        );
      } else {
        Gio.bus_get(name === 'session' ? Gio.BusType.SESSION : Gio.BusType.SYSTEM, null, (_source, result) =>
          finish(() => Gio.bus_get_finish(result)),
        );
      }
    });

  const connection = (name: BusName): Promise<Gio.DBusConnection> => {
    let known = connections.get(name);
    if (!known) {
      known = connect(name);
      connections.set(name, known);
      // A bus that could not be reached is asked again on the next call.
      known.catch(() => connections.delete(name));
    }
    return known;
  };

  return {
    async call(call: Call): Promise<unknown[]> {
      const bus = await connection(call.bus);
      const parameters = call.signature
        ? new GLib.Variant(call.signature, toGVariantValue(call.args ?? []))
        : null;
      return new Promise((resolve, reject) => {
        bus.call(
          call.name,
          call.path,
          call.iface,
          call.method,
          parameters,
          null,
          Gio.DBusCallFlags.NONE,
          CALL_TIMEOUT_MS,
          null,
          (_source, result) => {
            try {
              resolve(bus.call_finish(result).recursiveUnpack() as unknown[]);
            } catch (error) {
              reject(failure(error));
            }
          },
        );
      });
    },
  };
}

export interface GioSettingsOptions {
  readonly source?: Gio.SettingsSchemaSource;
  readonly backend?: Gio.SettingsBackend;
}

/** An `aa{sv}` value as rows of `Typed` fields, so it survives a round trip with its variant types. */
function dictRows(value: GLib.Variant): Record<string, Typed>[] {
  const rows: Record<string, Typed>[] = [];
  for (let row = 0; row < value.n_children(); row++) {
    const dict = value.get_child_value(row);
    const fields: Record<string, Typed> = {};
    for (let entry = 0; entry < dict.n_children(); entry++) {
      const pair = dict.get_child_value(entry);
      const key = String(pair.get_child_value(0).deepUnpack());
      let field = pair.get_child_value(1);
      if (field.get_type_string() === 'v') field = field.get_variant();
      fields[key] = new Typed(field.get_type_string(), field.deepUnpack());
    }
    rows.push(fields);
  }
  return rows;
}

export function createGioSettings(options: GioSettingsOptions = {}): DeviceSettings {
  const openSchema = (schema: string) => {
    const source = options.source ?? Gio.SettingsSchemaSource.get_default();
    return source?.lookup(schema, true) ?? null;
  };
  const open = (schema: string, key: string): Gio.Settings | null => {
    const found = openSchema(schema);
    if (!found || !found.has_key(key)) return null;
    return Gio.Settings.new_full(found, options.backend ?? null, null);
  };
  return {
    has: (schema) => openSchema(schema) !== null,
    getBoolean: (schema, key) => open(schema, key)?.get_boolean(key) ?? null,
    getDouble: (schema, key) => open(schema, key)?.get_double(key) ?? null,
    getDicts: (schema, key) => {
      const settings = open(schema, key);
      if (!settings) return null;
      const value = settings.get_value(key);
      return value.get_type_string() === 'aa{sv}' ? dictRows(value) : null;
    },
    setBoolean(schema, key, value) {
      const settings = open(schema, key);
      if (!settings || !settings.set_boolean(key, value)) return false;
      Gio.Settings.sync();
      return true;
    },
    setDouble(schema, key, value) {
      const settings = open(schema, key);
      if (!settings || !settings.set_double(key, value)) return false;
      Gio.Settings.sync();
      return true;
    },
    setDicts(schema, key, rows) {
      const settings = open(schema, key);
      // toGVariantValue builds the variant tree the aa{sv} signature describes.
      const packed = toGVariantValue(rows) as { [key: string]: GLib.Variant }[];
      if (!settings || !settings.set_value(key, new GLib.Variant('aa{sv}', packed))) return false;
      Gio.Settings.sync();
      return true;
    },
  };
}

const EXEC_TIMEOUT_MS = 5000;

export function createExec(): Exec {
  return {
    run: (argv) =>
      new Promise((resolve, reject) => {
        const [command, ...args] = argv;
        if (!command) {
          reject(new DeviceError('no command'));
          return;
        }
        execFile(command, args, { timeout: EXEC_TIMEOUT_MS, encoding: 'utf8' }, (error, stdout) => {
          if (error && typeof error.code !== 'number') {
            reject(new DeviceError(`${command} could not be run: ${error.message}`));
            return;
          }
          resolve({ status: typeof error?.code === 'number' ? error.code : 0, stdout: String(stdout) });
        });
      }),
  };
}

/** Free and total bytes of the home filesystem. A filesystem that reports neither answers `undefined`. */
export function createGioFilesystem(): HomeFilesystem {
  return () => {
    try {
      const info = Gio.File.new_for_path(GLib.get_home_dir()).query_filesystem_info(
        'filesystem::free,filesystem::total',
        null,
      );
      return {
        free: info.has_attribute('filesystem::free')
          ? Number(info.get_attribute_uint64('filesystem::free'))
          : undefined,
        total: info.has_attribute('filesystem::total')
          ? Number(info.get_attribute_uint64('filesystem::total'))
          : undefined,
      };
    } catch {
      return undefined;
    }
  };
}
