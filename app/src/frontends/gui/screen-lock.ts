/**
 * Whether the screen is locked, from the session's screen saver service (plan 2.5).
 *
 * GNOME answers on `org.gnome.ScreenSaver`, KDE and others on `org.freedesktop.ScreenSaver`; both have
 * `GetActive` and an `ActiveChanged(b)` signal. With neither service there is no lock to read, so the
 * screen counts as unlocked: nothing is hidden that the desktop could not have hidden anyway.
 */

import Gio from '@girs/gio-2.0';
import type GLib from '@girs/glib-2.0';

const SERVICES = [
  { name: 'org.gnome.ScreenSaver', path: '/org/gnome/ScreenSaver', iface: 'org.gnome.ScreenSaver' },
  {
    name: 'org.freedesktop.ScreenSaver',
    path: '/org/freedesktop/ScreenSaver',
    iface: 'org.freedesktop.ScreenSaver',
  },
] as const;

export interface ScreenLock {
  readonly locked: boolean;
  /** Called when the lock state changes. */
  onChange(callback: (locked: boolean) => void): void;
  dispose(): void;
}

/** A lock that is never locked, for a session with no screen saver and for tests. */
export const NO_SCREEN_LOCK: ScreenLock = { locked: false, onChange: () => {}, dispose: () => {} };

export function watchScreenLock(): ScreenLock {
  let locked = false;
  const listeners: Array<(locked: boolean) => void> = [];
  const proxies: Gio.DBusProxy[] = [];
  const set = (value: boolean): void => {
    if (value === locked) return;
    locked = value;
    for (const listener of listeners) listener(locked);
  };
  for (const service of SERVICES) {
    try {
      const proxy = Gio.DBusProxy.new_for_bus_sync(
        Gio.BusType.SESSION,
        Gio.DBusProxyFlags.DO_NOT_AUTO_START,
        null,
        service.name,
        service.path,
        service.iface,
        null,
      );
      if (proxy.get_name_owner() === null) continue;
      proxy.connect('g-signal', (_proxy, _sender, signal: string, parameters: GLib.Variant) => {
        if (signal === 'ActiveChanged') set(Boolean(parameters.get_child_value(0).get_boolean()));
      });
      try {
        const reply = proxy.call_sync('GetActive', null, Gio.DBusCallFlags.NONE, 1000, null);
        locked = Boolean(reply.get_child_value(0).get_boolean());
      } catch {
        // A service that cannot say is read as unlocked until its signal says otherwise.
      }
      proxies.push(proxy);
    } catch {
      // No such service on this desktop.
    }
  }
  return {
    get locked() {
      return locked;
    },
    onChange: (callback) => {
      listeners.push(callback);
    },
    dispose: () => {
      listeners.length = 0;
      proxies.length = 0;
    },
  };
}
