/**
 * A real pointer for a probe: `LOTSMAN_PROBE_INPUT=<werkstatt>/scripts/lib/headless-input.js` drives
 * the private compositor of `headless-run`, so a press arrives as a Wayland event with the
 * compositor's own time on it — the path a finger takes. A synthetic `emit('pressed')` skips the
 * event, its time and the main loop in between, which is exactly where a tap and a hold differ.
 *
 * Without the variable `pointerInput` is null and a probe says that it skipped the pointer half.
 */
import Gio from '@girs/gio-2.0';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

export const pointerInput = GLib.getenv('LOTSMAN_PROBE_INPUT');

function spawn(argv: string[]): Promise<boolean> {
  const process = Gio.Subprocess.new(argv, Gio.SubprocessFlags.NONE);
  return new Promise((resolve) => {
    process.wait_async(null, (_source, result) => {
      process.wait_finish(result);
      resolve(process.get_successful());
    });
  });
}

/** Steps of `headless-input.js` (`click X Y`, `hold X Y MS`, `key KEYSYM`, `chord MOD KEYSYM`), run while this main loop runs. */
export const pointerDo = (...steps: (string | number)[]): Promise<boolean> =>
  spawn(['gjs', '-m', pointerInput ?? '', ...steps.map(String)]);

/** Where the window's origin is on the monitor: found by a click, never assumed (a shell has a panel). */
let origin: [number, number] = [0, 0];

/**
 * Bring `window` under the pointer and learn where it is. False when no injected click arrives.
 * A headless GNOME Shell starts in its overview: Escape leaves it, and the first click may only
 * give the window the focus (measured on the OnePlus 6T, 2026-12-10).
 */
export async function calibratePointer(window: Gtk.Window): Promise<boolean> {
  const seen: [number, number][] = [];
  const click = new Gtk.GestureClick({ propagationPhase: Gtk.PropagationPhase.CAPTURE });
  click.connect('pressed', (_gesture, _n, x, y) => void seen.push([x, y]));
  window.add_controller(click);
  const aim: [number, number] = [120, 300];
  for (let i = 0; i < 5 && seen.length === 0; i++) {
    if (!window.isActive) await pointerDo('key', '0xff1b');
    await pointerDo('click', ...aim);
  }
  window.remove_controller(click);
  const hit = seen[0];
  if (!hit) return false;
  origin = [Math.round(aim[0] - hit[0]), Math.round(aim[1] - hit[1])];
  return true;
}

/** The centre of `widget` on the monitor, after `calibratePointer`. */
export function centreOf(widget: Gtk.Widget, window: Gtk.Widget): [number, number] {
  const [, bounds] = widget.compute_bounds(window);
  return [
    Math.round(origin[0] + bounds.origin.x + bounds.size.width / 2),
    Math.round(origin[1] + bounds.origin.y + bounds.size.height / 2),
  ];
}

/**
 * The window as GTK last painted it, as a PNG. No compositor capture: the phone has no
 * `gst-launch-1.0` for `window-shot.js`. False when the window has nothing to paint yet.
 */
export function paintWindow(window: Gtk.Window, path: string): boolean {
  const snapshot = new Gtk.Snapshot();
  new Gtk.WidgetPaintable({ widget: window }).snapshot(snapshot, window.get_width(), window.get_height());
  const node = snapshot.to_node();
  const renderer = window.get_renderer();
  if (!node || !renderer) return false;
  renderer.render_texture(node, null).save_to_png(path);
  return true;
}
