/**
 * Windows of two programs that belong together (`xdg-foreign`): one gives its window a name, the other calls it its
 * parent. Only under Wayland, and only where the compositor knows it; everywhere else there is no name.
 */

// Comes along to whoever imports this: a host's own type check does not read the types of this package.
// oxlint-disable-next-line typescript/triple-slash-reference -- an ambient declaration has no import form
/// <reference path="./types/gdkwayland-optional.d.ts" />

import GdkWayland from 'gi://GdkWayland?version=4.0&optional';
import GLib from '@girs/glib-2.0';
import type Gtk from '@girs/gtk-4.0';

/**
 * A compositor that knows this answers, on a busy or slow device late: 500 ms were too few there, and a page without a
 * parent ends up behind the chat after a question. One that never answers must not hold up the page for good.
 */
const NAME_MS = 3_000;

/** Name the window of `window`, or `null`. Give the name back with `dropHandle`. */
export function exportHandle(window: Gtk.Window): Promise<string | null> {
  return new Promise((resolve) => {
    const surface = window.get_surface();
    if (!GdkWayland || !(surface instanceof GdkWayland.WaylandToplevel)) return resolve(null);
    let isLate = false;
    let timer: number | null = GLib.timeout_add(GLib.PRIORITY_DEFAULT, NAME_MS, () => {
      timer = null;
      isLate = true;
      resolve(null);
      return GLib.SOURCE_REMOVE;
    });
    const stop = (): void => {
      if (timer !== null) GLib.source_remove(timer);
      timer = null;
    };
    const isAsked = surface.export_handle((_surface, handle) => {
      if (isLate) return dropHandle(window, handle);
      stop();
      resolve(handle);
    });
    if (isAsked) return;
    stop();
    resolve(null);
  });
}

export function dropHandle(window: Gtk.Window, handle: string | null): void {
  const surface = window.get_surface();
  if (handle && GdkWayland && surface instanceof GdkWayland.WaylandToplevel)
    surface.drop_exported_handle(handle);
}

/** Make the window with that name the parent of `window`. The compositor takes it only before it is shown. */
export function setParentHandle(window: Gtk.Window, handle: string): void {
  window.connect('realize', () => {
    const surface = window.get_surface();
    if (GdkWayland && surface instanceof GdkWayland.WaylandToplevel)
      surface.set_transient_for_exported(handle);
  });
}
