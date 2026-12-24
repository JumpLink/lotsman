/**
 * The narrowest a session row can get: no title, state, depth or device may ask for more than the
 * sidebar's minimum (260 px, `window.blp`). A row that does is not cut at its end: GTK gives it the
 * width it asks for and the whole sidebar loses its left edge.
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/session-row-width.ts --app gjs --outfile dist/session-row-width.gjs.mjs
 * LANGUAGE=de <werkstatt>/scripts/headless-run --size 360x720 -- ./node_modules/.bin/gjsify run dist/session-row-width.gjs.mjs
 * ```
 *
 * `LOTSMAN_PROBE_SHOT=<prefix>` saves `<prefix>-260.png` and `<prefix>-360.png`, `LOTSMAN_PROBE_DARK=1` in dark. Exits 1 on a failed case.
 */
import Adw from '@girs/adw-1';
import Gdk from '@girs/gdk-4.0';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

import type { SessionRecord } from '@lotsman/session';

import type { RowActivity } from '../../src/frontends/gui/chat-pool.ts';
import { APP_CSS } from '../../src/frontends/gui/css.ts';
import { SessionList } from '../../src/frontends/gui/session-list.ts';

Adw.init();
if (GLib.getenv('LOTSMAN_PROBE_DARK'))
  Adw.StyleManager.get_default().colorScheme = Adw.ColorScheme.FORCE_DARK;
const loop = new GLib.MainLoop(null, false);
// The app's own sheet: badges and chips have their size from it.
const css = new Gtk.CssProvider();
css.load_from_string(APP_CSS);
Gtk.StyleContext.add_provider_for_display(Gdk.Display.get_default()!, css, 600);
let failures = 0;
function check(name: string, ok: boolean, detail: string): void {
  print(`${ok ? 'ok     ' : 'FAILED '} ${name} — ${detail}`);
  if (!ok) failures += 1;
}
const pause = (ms: number): Promise<void> =>
  new Promise((resolve) =>
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => (resolve(), GLib.SOURCE_REMOVE)),
  );

function record(id: string, title: string, minutesAgo: number, parent?: string): SessionRecord {
  const at = new Date(Date.now() - minutesAgo * 60_000).toISOString();
  return {
    id,
    agent: 'pi',
    cwd: '/tmp/lotsman',
    principal: 'local',
    boundTo: null,
    createdAt: at,
    updatedAt: at,
    title,
    reattach: null,
    turns: [],
    ...(parent ? { parent } : {}),
  };
}

function listBoxOf(widget: Gtk.Widget | null): Gtk.ListBox | null {
  for (let child = widget; child; child = child.get_next_sibling()) {
    if (child instanceof Gtk.ListBox) return child;
    const inner = listBoxOf(child.get_first_child());
    if (inner) return inner;
  }
  return null;
}

async function shoot(window: Gtk.Window, path: string | null): Promise<void> {
  if (!path) return;
  const paintable = new Gtk.WidgetPaintable({ widget: window });
  await pause(300);
  const snapshot = new Gtk.Snapshot();
  paintable.snapshot(snapshot, window.get_width(), window.get_height());
  const node = snapshot.to_node();
  const renderer = window.get_renderer();
  if (node && renderer) renderer.render_texture(node, null).save_to_png(path);
  print(`shot: ${path}`);
}

const SIDEBAR_MIN = 260;

const hasClass = (widget: Gtk.Widget, name: string): boolean => {
  for (let child = widget.get_first_child(); child; child = child.get_next_sibling())
    if (child.has_css_class(name) || hasClass(child, name)) return true;
  return false;
};

async function main(): Promise<void> {
  const list = new SessionList({ onOpen: () => {} });
  const long = 'A title far too long for one line of a sidebar';
  const yesterday = 26 * 60;
  list.setSessions([
    record('d0', long, yesterday),
    record('d1', long, yesterday, 'd0'),
    record('d2', long, yesterday, 'd1'),
    record('d3', long, yesterday, 'd2'),
    record('d4', long, yesterday, 'd3'),
    record('solo', long, 9 * 24 * 60),
  ]);
  list.select('d4');
  const window = new Adw.Window({ defaultWidth: 360, defaultHeight: 640, content: list.widget });
  window.present();
  await pause(500);

  const box = listBoxOf(list.widget)!;
  const ids = ['d0', 'd1', 'd2', 'd3', 'd4', 'solo'];
  for (const activity of [null, 'running', 'waiting', 'failed', 'background', 'queued', 'stuck'] as const) {
    list.setActivity(new Map<string, RowActivity>(activity ? ids.map((id) => [id, activity]) : []));
    await pause(100);
    ids.forEach((id, index) => {
      const [min] = box.get_row_at_index(index)!.measure(Gtk.Orientation.HORIZONTAL, -1);
      check(`${id} ${activity ?? 'idle'}`, min <= SIDEBAR_MIN, `needs ${min} px`);
    });
    // GTK's own class for a window: a label with it is a box in the window's colour on the row.
    check(`${activity ?? 'idle'} paints no window`, !hasClass(box, 'background'), 'class `background`');
  }
  const [whole] = list.widget.measure(Gtk.Orientation.HORIZONTAL, -1);
  check('the whole list', whole <= SIDEBAR_MIN, `needs ${whole} px`);

  const shot = GLib.getenv('LOTSMAN_PROBE_SHOT');
  if (shot) {
    list.setActivity(
      new Map<string, RowActivity>([
        ['d0', 'running'],
        ['d1', 'waiting'],
        ['d2', 'background'],
        ['d3', 'queued'],
        ['solo', 'failed'],
      ]),
    );
    await shoot(window, `${shot}-360.png`);
    window.set_content(null);
    list.widget.widthRequest = SIDEBAR_MIN;
    list.widget.halign = Gtk.Align.START;
    window.set_content(list.widget);
    await shoot(window, `${shot}-260.png`);
  }
  loop.quit();
}

main().catch((error: unknown) => {
  print(`FAILED  ${String(error)}`);
  failures += 1;
  loop.quit();
});
await loop.runAsync();
imports.system.exit(failures > 0 ? 1 : 0);
