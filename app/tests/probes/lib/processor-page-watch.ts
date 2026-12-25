/** What `processor-page.ts` does in the window. Imported before `main.ts`, which does not return while it runs. */
import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

import { processorNotice } from '../../../src/core/processor-notice.ts';

const WIDTH = Number(GLib.getenv('PROBE_WIDTH') ?? 360);
const pause = (ms: number) =>
  new Promise<void>((done) =>
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => (done(), GLib.SOURCE_REMOVE)),
  );

function all<T extends Gtk.Widget>(root: Gtk.Widget, is: (w: Gtk.Widget) => w is T): T[] {
  const found: T[] = is(root) ? [root] : [];
  for (let c = root.get_first_child(); c; c = c.get_next_sibling()) found.push(...all(c, is));
  return found;
}

function shoot(window: Gtk.Window, name: string): void {
  const prefix = GLib.getenv('LOTSMAN_PROBE_SHOT');
  if (!prefix) return;
  const snapshot = new Gtk.Snapshot();
  new Gtk.WidgetPaintable({ widget: window }).snapshot(snapshot, window.get_width(), window.get_height());
  const node = snapshot.to_node();
  const renderer = window.get_renderer();
  if (node && renderer) renderer.render_texture(node, null).save_to_png(`${prefix}-${name}.png`);
}

const kept: string[] = [];
function check(what: string, ok: boolean): void {
  if (!ok) kept.push(what);
  print(`PROBE ${JSON.stringify({ [ok ? 'ok' : 'FAIL']: what })}`);
}

async function watch(): Promise<void> {
  let window: Gtk.Window | undefined;
  for (let tries = 0; !window && tries < 100; tries++) {
    await pause(200);
    window = Gtk.Window.list_toplevels().find((one): one is Gtk.Window => one instanceof Adw.ApplicationWindow);
  }
  if (!window) throw new Error('no window');
  window.set_default_size(WIDTH, 720);
  await pause(1500);
  // The notice is on the chat's side, as the one for memory; at this width the list is in front of it.
  for (const split of all(window, (w): w is Adw.NavigationSplitView => w instanceof Adw.NavigationSplitView))
    split.showContent = true;
  await pause(1000);
  const banner = all(window, (w): w is Adw.Banner => w instanceof Adw.Banner).find(
    (one) => one.revealed && /threads/i.test(one.title),
  );
  check('the banner is there', banner !== undefined);
  if (banner) {
    const label = all(banner, (w): w is Gtk.Label => w instanceof Gtk.Label).find(
      (one) => one.label === banner.title,
    );
    print(`PROBE ${JSON.stringify({ banner: banner.title, width: window.get_width() })}`);
    check('its text is whole', label !== undefined && !label.get_layout().is_ellipsized());
    shoot(window, 'banner');
    const { title } = banner;
    const long = 'WWW Mmm example words that go on and on and on';
    for (const [waiting, user] of [
      [12, { kind: 'session', session: 'x', threads: 128 }],
      [0, { kind: 'session', session: 'x', threads: 128 }],
      [12, { kind: 'left', threads: 128 }],
    ] as const) {
      banner.title = processorNotice({ overloaded: true, since: 0, users: [user] }, 128, waiting, () => long)!;
      await pause(300);
      check(`whole as well: ${banner.title}`, label !== undefined && !label.get_layout().is_ellipsized());
    }
    banner.title = title;
    banner.emit('button-clicked');
    await pause(1500);
    check('it went away with its button', !banner.revealed);
  }
  const buttons = all(window, (w): w is Gtk.Button => w instanceof Gtk.Button && /^(Start Now|Jetzt starten)$/.test(w.label ?? ''));
  check('two sessions wait', buttons.length === 2);
  check('nothing is wider than the window', window.get_width() <= WIDTH);
  shoot(window, 'page');
  print(`PROBE ${JSON.stringify({ kept: kept.length > 0 ? kept : 'nothing' })}`);
  await pause(200);
  (imports as unknown as { system: { exit(code: number): never } }).system.exit(kept.length > 0 ? 1 : 0);
}
void watch().catch((error: unknown) => {
  print(`PROBE ${JSON.stringify({ kept: [String(error)] })}`);
  (imports as unknown as { system: { exit(code: number): never } }).system.exit(1);
});
