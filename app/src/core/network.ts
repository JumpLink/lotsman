/** What the system says about the connection in use. Kept apart because it needs GLib. */

import Gio from '@girs/gio-2.0';

/** Online, and not on a connection that is paid for by the byte. Unknown counts as not. */
export function freeConnection(): boolean {
  try {
    const monitor = Gio.NetworkMonitor.get_default();
    return monitor.get_network_available() && !monitor.get_network_metered();
  } catch {
    return false;
  }
}
