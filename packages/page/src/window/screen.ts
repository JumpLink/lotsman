/** The screen a window is on, as the compositor says. */

import type Gdk from '@girs/gdk-4.0';
import type Gtk from '@girs/gtk-4.0';

import type { Screen } from '../screen.ts';

/** `null` while the window is on none, or on more than the compositor names. */
export function screenOf(window: Gtk.Window): Screen | null {
  const surface = window.get_surface();
  const display = window.get_display();
  // Before it is mapped a window is on no monitor; with one monitor there is no question which.
  const monitor =
    (surface && display.get_monitor_at_surface(surface)) ??
    (display.get_monitors().get_n_items() === 1 ? (display.get_monitors().get_item(0) as Gdk.Monitor) : null);
  const area = monitor?.get_geometry();
  return area ? { width: area.width, height: area.height } : null;
}
