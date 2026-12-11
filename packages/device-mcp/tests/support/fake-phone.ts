/**
 * A fake phone: a private `dbus-daemon --session` with small mock services on it, a temporary LED
 * directory, a private GSettings schema source on a memory backend and a fake `wpctl`.
 *
 * Nothing here touches the real session or system bus: the daemon is started by the test, both bus
 * names of the context point at its address, and `DBUS_SESSION_BUS_ADDRESS` is never read.
 */

import Gio from '@girs/gio-2.0';
import GLib from '@girs/glib-2.0';
import { DatabaseSync } from '@gjsify/sqlite';

import type { DeviceContext, Exec } from '../../src/bus.ts';
import { createGioBus, createGioSettings } from '../../src/gio-bus.gjs.ts';

type Impl = Record<string, unknown>;

/** The settings GNOME Clocks keeps its alarms in, on a phone that has it. */
const CLOCKS_SCHEMA = `
  <schema id="org.gnome.clocks" path="/org/gnome/clocks/">
    <key name="alarms" type="aa{sv}"><default>[]</default></key>
  </schema>`;

const schemas = (clocks: boolean): string => `<schemalist>
  <schema id="org.gnome.desktop.notifications" path="/org/gnome/desktop/notifications/">
    <key name="show-banners" type="b"><default>true</default></key>
  </schema>
  <schema id="vibeos.Dialer" path="/vibeos/dialer/">
    <key name="ring-volume" type="d"><default>0.7</default></key>
  </schema>
  <schema id="vibeos.Clock" path="/vibeos/clock/">
    <key name="alarm-volume" type="d"><default>0.5</default></key>
  </schema>${clocks ? CLOCKS_SCHEMA : ''}
</schemalist>`;

const iface = (name: string, body: string) => `<node><interface name="${name}">${body}</interface></node>`;

// What names the phone or the SIM, as the mock's ModemManager answer carries it: the tool reads its
// few fields out of that answer, and the privacy test asserts none of these ever reaches a reply.
const IMEI = '356938035643809';
const EQUIPMENT_ID = '990000862471854';
const OWN_NUMBER = '+491635551234';
const REVISION = 'bait-hardware-revision-42';
const IMSI = '262019876543210';
const ICCID = '8949119876543212345';
const SIM_IDENTIFIER = 'bait-sim-identifier';
export const IDENTIFIER_BAIT: readonly string[] = [
  IMEI,
  EQUIPMENT_ID,
  OWN_NUMBER,
  REVISION,
  IMSI,
  ICCID,
  SIM_IDENTIFIER,
];

export interface PhoneOptions {
  /** Sources that are not on this phone: `modem` (no modem hardware: NetworkManager lists no modem device and ModemManager reports none), `mm` (no ModemManager at all), `bluez`, `clock`, `dialer`, `upower`, `shell`, `rfkill`, `ppd`, `logind`, `nm`, `power`, `storage`. */
  readonly without?: readonly string[];
  readonly batteryPresent?: boolean;
  /** Whether ModemManager reports a second modem: the first one in its answer wins, as in Vibe. */
  readonly secondModem?: boolean;
  /** Whether GNOME Clocks is installed: its settings schema is on the phone. */
  readonly clocksSchema?: boolean;
  /** Whether GNOME Clocks is running: it owns its bus name on the private bus. */
  readonly clocksRunning?: boolean;
  /** Whether GNOME Calls is running: it owns its bus name on the private bus, so it answers for the live call. */
  readonly gnomeCallsRunning?: boolean;
  /**
   * GNOME Calls' history, written once into the mock's records.db before any read. The columns are
   * the ones its GOM resource keeps; the timestamps are the ISO-8601 strings it stores.
   */
  readonly gnomeRecords?: readonly {
    readonly target: string;
    readonly inbound: boolean;
    readonly start: string;
    readonly answered?: string;
    readonly end?: string;
  }[];
}

export class FakePhone {
  /** Every call and property write a mock received, in order. */
  readonly calls: string[] = [];
  readonly state = {
    airplane: false,
    wwan: true,
    wireless: true,
    modemState: 100,
    mobile: {
      sim: true,
      state: 11,
      signal: 80,
      tech: 1 << 14,
      operator: 'Vibecom',
      registration: 1,
    },
    profile: 'balanced',
    brightness: 0.5,
    bluetooth: true,
    mediaVolume: 0.4,
    mediaMuted: false,
    battery: { Percentage: 62, State: 2, TimeToEmpty: 9000, TimeToFull: 0, IsPresent: true } as Record<
      string,
      unknown
    >,
    alarms: [] as {
      id: number;
      hour: number;
      minute: number;
      days: number;
      enabled: boolean;
      label: string;
    }[],
    nextAlarmId: 1,
    // The Dialer's call log as GetCallLog answers it: newest first, every row the full wire dict.
    callLog: [] as {
      _id: number;
      number: string;
      date: number;
      duration: number;
      type: number;
      presentation: number;
    }[],
    // The Dialer's live calls, as its Calls property carries them: all nine wire fields.
    liveCalls: [] as {
      id: number;
      number: string;
      presentation: number;
      direction: number;
      state: number;
      end: number;
      created: number;
      connected: number;
      multiparty: boolean;
    }[],
    // GNOME Calls' live calls, as its ObjectManager answer carries each one.
    gnomeCalls: [] as { Inbound: boolean; State: number; Id: string; DisplayName: string }[],
    wifiNetwork: 'Cafe' as string | null,
    storage: { free: 32_000_000_000, total: 64_000_000_000 },
    screenBrightness: 65,
  };
  readonly ledsDir: string;
  readonly udevDir: string;
  /** Where the calls tools look for GNOME Calls' records.db; the mock writes it there once. */
  readonly callsRecordDir: string;
  private readonly dir: string;
  private readonly daemon: Gio.Subprocess;
  private readonly address: string;
  private readonly connections: Gio.DBusConnection[] = [];
  private readonly settingsSource: Gio.SettingsSchemaSource;
  private readonly settingsBackend = Gio.memory_settings_backend_new();
  now = new Date(2026, 0, 5, 10, 0, 0); // a Monday

  constructor(private readonly options: PhoneOptions = {}) {
    this.dir = GLib.dir_make_tmp('lotsman-device-mcp-XXXXXX');
    this.ledsDir = `${this.dir}/leds`;
    this.udevDir = `${this.dir}/udev`;
    this.callsRecordDir = `${this.dir}/calls-record`;
    GLib.mkdir_with_parents(`${this.ledsDir}/white:torch`, 0o755);
    GLib.mkdir_with_parents(this.udevDir, 0o755);
    GLib.file_set_contents(`${this.ledsDir}/white:torch/max_brightness`, '255\n');
    GLib.file_set_contents(`${this.ledsDir}/white:torch/brightness`, '0\n');
    GLib.file_set_contents(`${this.udevDir}/+leds:white:torch`, 'E:GM_TORCH_MIN_BRIGHTNESS=100\n');

    GLib.mkdir_with_parents(`${this.dir}/schemas`, 0o755);
    GLib.file_set_contents(
      `${this.dir}/schemas/test.gschema.xml`,
      schemas(this.options.clocksSchema ?? false),
    );
    Gio.Subprocess.new(['glib-compile-schemas', `${this.dir}/schemas`], Gio.SubprocessFlags.NONE).wait_check(
      null,
    );
    // No parent: a chained source would also see this workstation's schemas, and the alarms backend
    // probes for one, so the test must only ever see what it installed itself.
    this.settingsSource = Gio.SettingsSchemaSource.new_from_directory(`${this.dir}/schemas`, null, false);

    // GNOME Calls' records.db, as its GOM resource lays the table out: the reader must survive what
    // the real database writes, so the mock creates the real shape once, before anything reads it.
    if (this.options.gnomeRecords) {
      GLib.mkdir_with_parents(this.callsRecordDir, 0o755);
      const db = new DatabaseSync(`${this.callsRecordDir}/records.db`);
      try {
        db.sqlExec(
          'CREATE TABLE IF NOT EXISTS calls (' +
            'id INTEGER PRIMARY KEY AUTOINCREMENT, target TEXT, inbound INTEGER, start TEXT, ' +
            'answered TEXT, "end" TEXT, protocol TEXT)',
        );
        const insert = db.prepare(
          'INSERT INTO calls (target, inbound, start, answered, "end", protocol) VALUES (?, ?, ?, ?, ?, ?)',
        );
        for (const record of this.options.gnomeRecords) {
          insert.run(
            record.target,
            record.inbound ? 1 : 0,
            record.start,
            record.answered ?? null,
            record.end ?? null,
            'tel',
          );
        }
      } finally {
        db.close();
      }
    }

    this.daemon = Gio.Subprocess.new(
      ['dbus-daemon', '--session', '--nofork', '--print-address=1'],
      Gio.SubprocessFlags.STDOUT_PIPE,
    );
    const out = new Gio.DataInputStream({ base_stream: this.daemon.get_stdout_pipe()! });
    const [line] = out.read_line_utf8(null);
    if (!line) throw new Error('the private dbus-daemon printed no address');
    this.address = line;
    this.serve();
  }

  context(): DeviceContext {
    const media: Exec = {
      run: async (argv) => {
        this.calls.push(`exec ${argv.join(' ')}`);
        const [, verb, , value] = argv;
        if (verb === 'get-volume') {
          return {
            status: 0,
            stdout: `Volume: ${this.state.mediaVolume.toFixed(2)}${this.state.mediaMuted ? ' [MUTED]' : ''}\n`,
          };
        }
        if (verb === 'set-volume') this.state.mediaVolume = Number(value);
        if (verb === 'set-mute') this.state.mediaMuted = value === '1';
        return { status: 0, stdout: '' };
      },
    };
    return {
      bus: createGioBus({ addresses: { session: this.address, system: this.address } }),
      settings: createGioSettings({ source: this.settingsSource, backend: this.settingsBackend }),
      exec: media,
      ledsDir: this.ledsDir,
      udevDir: this.udevDir,
      wpctl: 'wpctl',
      now: () => this.now,
      callsRecordDir: this.callsRecordDir,
      ...(this.has('storage') ? { homeFilesystem: () => this.state.storage } : {}),
    };
  }

  torchBrightness(): number {
    const [, bytes] = GLib.file_get_contents(`${this.ledsDir}/white:torch/brightness`);
    return Number.parseInt(new TextDecoder().decode(bytes), 10);
  }

  settings(): ReturnType<typeof createGioSettings> {
    return createGioSettings({ source: this.settingsSource, backend: this.settingsBackend });
  }

  dispose(): void {
    for (const connection of this.connections) connection.close_sync(null);
    this.daemon.force_exit();
    GLib.spawn_command_line_sync(`rm -rf ${this.dir}`);
  }

  // ── the services ───────────────────────────────────────────────────────────────────────────────

  private has(service: string): boolean {
    return !(this.options.without ?? []).includes(service);
  }

  private connect(name: string): Gio.DBusConnection {
    const connection = Gio.DBusConnection.new_for_address_sync(
      this.address,
      Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT | Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION,
      null,
      null,
    );
    connection.call_sync(
      'org.freedesktop.DBus',
      '/org/freedesktop/DBus',
      'org.freedesktop.DBus',
      'RequestName',
      new GLib.Variant('(su)', [name, 0]),
      null,
      Gio.DBusCallFlags.NONE,
      -1,
      null,
    );
    this.connections.push(connection);
    return connection;
  }

  private publish(connection: Gio.DBusConnection, path: string, xml: string, impl: Impl): void {
    Gio.DBusExportedObject.wrapJSObject(xml, impl).export(connection, path);
  }

  /** An `rw` property whose writes are logged. */
  private prop<T>(name: string, read: () => T, write?: (value: T) => void): Impl {
    const impl: Impl = {};
    Object.defineProperty(impl, name, {
      enumerable: true,
      get: read,
      ...(write
        ? {
            set: (value: T) => {
              this.calls.push(`set ${name} ${String(value)}`);
              write(value);
            },
          }
        : {}),
    });
    return impl;
  }

  private serve(): void {
    const s = this.state;
    const note = (text: string) => this.calls.push(text);

    if (this.has('logind')) {
      const connection = this.connect('org.freedesktop.login1');
      this.publish(
        connection,
        '/org/freedesktop/login1/session/auto',
        iface(
          'org.freedesktop.login1.Session',
          '<method name="SetBrightness"><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="u" direction="in"/></method>',
        ),
        {
          SetBrightness: (subsystem: string, name: string, level: number) => {
            note(`SetBrightness ${subsystem} ${name} ${level}`);
            GLib.file_set_contents(`${this.ledsDir}/${name}/brightness`, `${level}\n`);
          },
        },
      );
    }

    if (this.has('rfkill')) {
      const connection = this.connect('org.gnome.SettingsDaemon.Rfkill');
      this.publish(
        connection,
        '/org/gnome/SettingsDaemon/Rfkill',
        iface(
          'org.gnome.SettingsDaemon.Rfkill',
          '<property name="AirplaneMode" type="b" access="readwrite"/>',
        ),
        this.prop(
          'AirplaneMode',
          () => s.airplane,
          (v) => (s.airplane = v),
        ),
      );
    }

    if (this.has('ppd')) {
      const connection = this.connect('net.hadess.PowerProfiles');
      this.publish(
        connection,
        '/net/hadess/PowerProfiles',
        iface('net.hadess.PowerProfiles', '<property name="ActiveProfile" type="s" access="readwrite"/>'),
        this.prop(
          'ActiveProfile',
          () => s.profile,
          (v) => (s.profile = v),
        ),
      );
    }

    if (this.has('shell')) {
      const connection = this.connect('vibeos.Shell');
      this.publish(
        connection,
        '/vibeos/Shell',
        iface('vibeos.Shell', '<property name="Brightness" type="d" access="readwrite"/>'),
        this.prop(
          'Brightness',
          () => s.brightness,
          (v) => (s.brightness = v),
        ),
      );
    }

    if (this.has('power')) {
      const connection = this.connect('org.gnome.SettingsDaemon.Power');
      this.publish(
        connection,
        '/org/gnome/SettingsDaemon/Power',
        iface(
          'org.gnome.SettingsDaemon.Power.Screen',
          '<property name="Brightness" type="i" access="read"/>',
        ),
        this.prop('Brightness', () => s.screenBrightness),
      );
    }

    if (this.has('upower')) {
      const connection = this.connect('org.freedesktop.UPower');
      const impl: Impl = {};
      for (const key of ['Percentage', 'State', 'TimeToEmpty', 'TimeToFull', 'IsPresent']) {
        Object.defineProperty(impl, key, {
          enumerable: true,
          get: () => (key === 'IsPresent' ? (this.options.batteryPresent ?? true) : s.battery[key]),
        });
      }
      this.publish(
        connection,
        '/org/freedesktop/UPower/devices/DisplayDevice',
        iface(
          'org.freedesktop.UPower.Device',
          '<property name="Percentage" type="d" access="read"/><property name="State" type="u" access="read"/>' +
            '<property name="TimeToEmpty" type="x" access="read"/><property name="TimeToFull" type="x" access="read"/>' +
            '<property name="IsPresent" type="b" access="read"/>',
        ),
        impl,
      );
    }

    if (this.has('nm')) {
      const connection = this.connect('org.freedesktop.NetworkManager');
      const modem = '/org/freedesktop/NetworkManager/Devices/1';
      const wifiDevice = '/org/freedesktop/NetworkManager/Devices/2';
      const active = '/org/freedesktop/NetworkManager/ActiveConnection/1';
      const manager: Impl = {
        GetDevices: () => (this.has('modem') ? [modem, wifiDevice] : [wifiDevice]),
        ActivateConnection: (connectionPath: string, device: string, specific: string) => {
          note(`ActivateConnection ${connectionPath} ${device} ${specific}`);
          s.modemState = 100;
          return '/org/freedesktop/NetworkManager/ActiveConnection/2';
        },
        ...this.prop(
          'WwanEnabled',
          () => s.wwan,
          (v) => (s.wwan = v),
        ),
        ...this.prop(
          'WirelessEnabled',
          () => s.wireless,
          (v) => (s.wireless = v),
        ),
        ...this.prop('ActiveConnections', () => (s.wifiNetwork ? [active] : [])),
      };
      // `...` copies a property's value, not its accessor: define the accessors again.
      for (const key of ['WwanEnabled', 'WirelessEnabled', 'ActiveConnections']) {
        const source =
          key === 'WwanEnabled'
            ? this.prop(
                key,
                () => s.wwan,
                (v) => (s.wwan = v),
              )
            : key === 'WirelessEnabled'
              ? this.prop(
                  key,
                  () => s.wireless,
                  (v) => (s.wireless = v),
                )
              : this.prop(key, () => (s.wifiNetwork ? [active] : []));
        Object.defineProperty(manager, key, Object.getOwnPropertyDescriptor(source, key)!);
      }
      this.publish(
        connection,
        '/org/freedesktop/NetworkManager',
        iface(
          'org.freedesktop.NetworkManager',
          '<method name="GetDevices"><arg type="ao" direction="out"/></method>' +
            '<method name="ActivateConnection"><arg type="o" direction="in"/><arg type="o" direction="in"/><arg type="o" direction="in"/><arg type="o" direction="out"/></method>' +
            '<property name="WwanEnabled" type="b" access="readwrite"/><property name="WirelessEnabled" type="b" access="readwrite"/>' +
            '<property name="ActiveConnections" type="ao" access="read"/>',
        ),
        manager,
      );
      const device = (type: number, getState: () => number, disconnect?: () => void): Impl => {
        const impl: Impl = {
          Disconnect: () => disconnect?.(),
        };
        Object.defineProperty(impl, 'DeviceType', { enumerable: true, get: () => type });
        Object.defineProperty(impl, 'State', { enumerable: true, get: getState });
        return impl;
      };
      const deviceXml = iface(
        'org.freedesktop.NetworkManager.Device',
        '<method name="Disconnect"/><property name="DeviceType" type="u" access="read"/><property name="State" type="u" access="read"/>',
      );
      this.publish(
        connection,
        modem,
        deviceXml,
        device(
          8,
          () => s.modemState,
          () => {
            note('Disconnect');
            s.modemState = 30;
          },
        ),
      );
      this.publish(
        connection,
        wifiDevice,
        deviceXml,
        device(2, () => 100),
      );
      const activeImpl: Impl = {};
      Object.defineProperty(activeImpl, 'Type', { enumerable: true, get: () => '802-11-wireless' });
      Object.defineProperty(activeImpl, 'State', { enumerable: true, get: () => 2 });
      Object.defineProperty(activeImpl, 'Id', { enumerable: true, get: () => s.wifiNetwork ?? '' });
      this.publish(
        connection,
        active,
        iface(
          'org.freedesktop.NetworkManager.Connection.Active',
          '<property name="Type" type="s" access="read"/><property name="State" type="u" access="read"/><property name="Id" type="s" access="read"/>',
        ),
        activeImpl,
      );
    }

    if (this.has('mm')) {
      const connection = this.connect('org.freedesktop.ModemManager1');
      const variant = (signature: string, value: unknown) => new GLib.Variant(signature, value);
      // Built per call: the tests change phone.state.mobile between calls and expect the answer to follow.
      const managedObjects = () => {
        const objects: Record<string, Record<string, Record<string, GLib.Variant>>> = {};
        if (this.has('modem')) {
          // The whole vardict is what ModemManager answers, the identifiers included: the tool reads its
          // few fields out of it, which is exactly what the privacy test checks.
          objects['/org/freedesktop/ModemManager1/Modem/0'] = {
            'org.freedesktop.ModemManager1.Modem': {
              Sim: variant('o', s.mobile.sim ? '/org/freedesktop/ModemManager1/SIM/0' : '/'),
              State: variant('i', s.mobile.state),
              SignalQuality: variant('(ub)', [s.mobile.signal, true]),
              AccessTechnologies: variant('u', s.mobile.tech),
              Imei: variant('s', IMEI),
              EquipmentIdentifier: variant('s', EQUIPMENT_ID),
              OwnNumbers: variant('as', [OWN_NUMBER]),
              Revision: variant('s', REVISION),
            },
            'org.freedesktop.ModemManager1.Modem.Modem3gpp': {
              OperatorName: variant('s', s.mobile.operator),
              RegistrationState: variant('u', s.mobile.registration),
            },
          };
          if (s.mobile.sim) {
            objects['/org/freedesktop/ModemManager1/SIM/0'] = {
              'org.freedesktop.ModemManager1.Sim': {
                Imsi: variant('s', IMSI),
                Iccid: variant('s', ICCID),
                SimIdentifier: variant('s', SIM_IDENTIFIER),
              },
            };
          }
        }
        if (this.options.secondModem) {
          objects['/org/freedesktop/ModemManager1/Modem/1'] = {
            'org.freedesktop.ModemManager1.Modem': {
              Sim: variant('o', '/'),
              State: variant('i', 8),
              SignalQuality: variant('(ub)', [20, true]),
              AccessTechnologies: variant('u', 0x1e),
            },
            'org.freedesktop.ModemManager1.Modem.Modem3gpp': {
              OperatorName: variant('s', 'OtherNet'),
              RegistrationState: variant('u', 5),
            },
          };
        }
        return new GLib.Variant('(a{oa{sa{sv}}})', [objects]);
      };
      this.publish(
        connection,
        '/org/freedesktop/ModemManager1',
        iface(
          'org.freedesktop.DBus.ObjectManager',
          '<method name="GetManagedObjects"><arg type="a{oa{sa{sv}}}" direction="out"/></method>',
        ),
        {
          GetManagedObjects: managedObjects,
        },
      );
    }

    if (this.has('bluez')) {
      const connection = this.connect('org.bluez');
      const variant = (signature: string, value: unknown) => new GLib.Variant(signature, value);
      this.publish(
        connection,
        '/',
        iface(
          'org.freedesktop.DBus.ObjectManager',
          '<method name="GetManagedObjects"><arg type="a{oa{sa{sv}}}" direction="out"/></method>',
        ),
        {
          GetManagedObjects: () =>
            new GLib.Variant('(a{oa{sa{sv}}})', [
              {
                '/org/bluez/hci0': {
                  'org.bluez.Adapter1': { Powered: variant('b', s.bluetooth) },
                },
                '/org/bluez/hci0/dev_AA': {
                  'org.bluez.Device1': { Alias: variant('s', 'Headset'), Connected: variant('b', true) },
                },
                '/org/bluez/hci0/dev_BB': {
                  'org.bluez.Device1': { Alias: variant('s', 'Car'), Connected: variant('b', false) },
                },
              },
            ]),
        },
      );
      this.publish(
        connection,
        '/org/bluez/hci0',
        iface('org.bluez.Adapter1', '<property name="Powered" type="b" access="readwrite"/>'),
        this.prop(
          'Powered',
          () => s.bluetooth,
          (v) => (s.bluetooth = v),
        ),
      );
    }

    if (this.has('clock')) {
      const connection = this.connect('vibeos.Clock.Alarms');
      const plain = (value: unknown): unknown => (value instanceof GLib.Variant ? value.deepUnpack() : value);
      this.publish(
        connection,
        '/vibeos/Clock/Alarms',
        iface(
          'vibeos.Clock.Alarms',
          '<method name="GetAlarms"><arg type="aa{sv}" direction="out"/></method>' +
            '<method name="AddAlarm"><arg type="a{sv}" direction="in"/><arg type="u" direction="out"/></method>' +
            '<method name="DeleteAlarm"><arg type="u" direction="in"/></method>',
        ),
        {
          GetAlarms: () =>
            new GLib.Variant('(aa{sv})', [
              s.alarms.map((alarm) => ({
                id: new GLib.Variant('u', alarm.id),
                hour: new GLib.Variant('i', alarm.hour),
                minute: new GLib.Variant('i', alarm.minute),
                days: new GLib.Variant('u', alarm.days),
                enabled: new GLib.Variant('b', alarm.enabled),
                label: new GLib.Variant('s', alarm.label),
              })),
            ]),
          AddAlarm: (fields: Record<string, unknown>) => {
            const alarm = {
              id: s.nextAlarmId++,
              hour: Number(plain(fields['hour'])),
              minute: Number(plain(fields['minute'])),
              days: Number(plain(fields['days'])),
              enabled: plain(fields['enabled']) === true,
              label: String(plain(fields['label'])),
            };
            s.alarms.push(alarm);
            note(`AddAlarm ${alarm.hour}:${alarm.minute} days=${alarm.days} "${alarm.label}"`);
            return alarm.id;
          },
          DeleteAlarm: (id: number) => {
            note(`DeleteAlarm ${id}`);
            s.alarms = s.alarms.filter((alarm) => alarm.id !== id);
          },
        },
      );
    }

    if (this.has('dialer')) {
      const connection = this.connect('vibeos.Dialer.Calls');
      const dialer: Impl = {
        // GetCallLog answers the whole log, newest first; the tool takes its own limit off it.
        GetCallLog: () =>
          new GLib.Variant('(aa{sv})', [
            s.callLog.map((row) => ({
              _id: new GLib.Variant('x', row._id),
              number: new GLib.Variant('s', row.number),
              date: new GLib.Variant('x', row.date),
              duration: new GLib.Variant('x', row.duration),
              type: new GLib.Variant('u', row.type),
              presentation: new GLib.Variant('u', row.presentation),
            })),
          ]),
      };
      // The Calls property, built per read so the tests can change phone.state.liveCalls.
      Object.defineProperty(dialer, 'Calls', {
        enumerable: true,
        get: () =>
          s.liveCalls.map((row) => ({
            id: new GLib.Variant('u', row.id),
            number: new GLib.Variant('s', row.number),
            presentation: new GLib.Variant('u', row.presentation),
            direction: new GLib.Variant('u', row.direction),
            state: new GLib.Variant('u', row.state),
            end: new GLib.Variant('u', row.end),
            created: new GLib.Variant('x', row.created),
            connected: new GLib.Variant('x', row.connected),
            multiparty: new GLib.Variant('b', row.multiparty),
          })),
      });
      this.publish(
        connection,
        '/vibeos/Dialer/Calls',
        iface(
          'vibeos.Dialer.Calls',
          '<method name="GetCallLog"><arg type="aa{sv}" direction="out"/></method>' +
            '<property name="Calls" type="aa{sv}" access="read"/>',
        ),
        dialer,
      );
    }

    // A running GNOME Calls answers for its live calls over the ObjectManager it exports.
    if (this.options.gnomeCallsRunning) {
      const connection = this.connect('org.gnome.Calls');
      this.publish(
        connection,
        '/org/gnome/Calls',
        iface(
          'org.freedesktop.DBus.ObjectManager',
          '<method name="GetManagedObjects"><arg type="a{oa{sa{sv}}}" direction="out"/></method>',
        ),
        {
          GetManagedObjects: () =>
            new GLib.Variant('(a{oa{sa{sv}}})', [
              Object.fromEntries(
                s.gnomeCalls.map((call, index) => [
                  `/org/gnome/Calls/Call/${index}`,
                  {
                    'org.gnome.Calls.Call': {
                      Inbound: new GLib.Variant('b', call.Inbound),
                      State: new GLib.Variant('u', call.State),
                      Id: new GLib.Variant('s', call.Id),
                      DisplayName: new GLib.Variant('s', call.DisplayName),
                    },
                  },
                ]),
              ),
            ]),
        },
      );
    }

    // A running GNOME Clocks owns its bus name — all the alarms backend's write guard looks for.
    if (this.options.clocksRunning) this.connect('org.gnome.clocks');
  }
}
