/**
 * The pictures of paired devices (`device-icon.ts`): every form with every system, the chips in the session
 * list and the rows of the devices page. Synthetic devices only.
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/device-icons.ts --app gjs --outfile dist/device-icons.gjs.mjs
 * <werkstatt>/scripts/headless-run --size 360x720 -- ./node_modules/.bin/gjsify run dist/device-icons.gjs.mjs
 * ```
 *
 * `LOTSMAN_PROBE_SHOT=<prefix>` saves `<prefix>-list.png` and `<prefix>-page.png`, `LOTSMAN_PROBE_DARK=1` in
 * dark. Exits 1 on a failed case.
 */
import Adw from '@girs/adw-1';
import Gdk from '@girs/gdk-4.0';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

import { DEVICE_FORMS, type DeviceLook, type DeviceManager, type DeviceView } from '@lotsman/core';

import { RemoteRows } from '../../src/core/remote-rows.ts';
import { APP_CSS } from '../../src/frontends/gui/css.ts';
import { deviceIcon } from '../../src/frontends/gui/device-icon.ts';
import { DevicesPage } from '../../src/frontends/gui/devices-page.ts';
import { SessionList } from '../../src/frontends/gui/session-list.ts';

Adw.init();
if (GLib.getenv('LOTSMAN_PROBE_DARK'))
  Adw.StyleManager.get_default().colorScheme = Adw.ColorScheme.FORCE_DARK;
const loop = new GLib.MainLoop(null, false);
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

/** What is drawn, as bytes; the pictures have to differ from each other. */
function drawn(widget: Gtk.Widget, window: Gtk.Window): string {
  const snapshot = new Gtk.Snapshot();
  new Gtk.WidgetPaintable({ widget }).snapshot(snapshot, widget.get_width(), widget.get_height());
  const node = snapshot.to_node();
  if (!node) return '';
  const bytes = window.get_renderer()!.render_texture(node, null).save_to_png_bytes();
  return GLib.compute_checksum_for_bytes(GLib.ChecksumType.SHA256, bytes) ?? '';
}

async function shoot(window: Gtk.Window, name: string): Promise<void> {
  const prefix = GLib.getenv('LOTSMAN_PROBE_SHOT');
  if (!prefix) return;
  await pause(300);
  const snapshot = new Gtk.Snapshot();
  new Gtk.WidgetPaintable({ widget: window }).snapshot(snapshot, window.get_width(), window.get_height());
  const node = snapshot.to_node();
  if (node) window.get_renderer()!.render_texture(node, null).save_to_png(`${prefix}-${name}.png`);
  print(`shot: ${prefix}-${name}.png`);
}

interface Machine {
  readonly id: string;
  readonly name: string;
  readonly online: boolean;
  readonly look?: DeviceLook;
}
const MACHINES: readonly Machine[] = [
  { id: 'dev_1', name: 'workbench', online: true, look: { os: 'linux', form: 'desktop' } },
  { id: 'dev_2', name: 'pocket', online: true, look: { os: 'linux', form: 'phone' } },
  { id: 'dev_3', name: 'studio', online: true, look: { os: 'darwin', form: 'laptop' } },
  { id: 'dev_4', name: 'office', online: false, look: { os: 'win32', form: 'desktop' } },
  { id: 'dev_5', name: 'cellar', online: true, look: { os: 'linux', form: 'server' } },
  { id: 'dev_6', name: 'sofa', online: false, look: { os: 'linux', form: 'tablet' } },
  { id: 'dev_7', name: 'older', online: true },
];

async function main(): Promise<void> {
  const window = new Adw.Window({ defaultWidth: 360, defaultHeight: 700 });
  const looks = DEVICE_FORMS.flatMap((form) =>
    ['linux', 'darwin', 'win32', 'other'].map((os) => ({ os, form })),
  );
  const flow = new Gtk.FlowBox({ maxChildrenPerLine: 4 });
  const icons = looks.map((look) => deviceIcon(look, 32));
  for (const icon of icons) flow.append(icon);
  window.set_content(flow);
  window.present();
  await pause(500);
  const pictures = new Set(icons.map((icon) => drawn(icon, window)));
  check(
    'every form and system has its own picture',
    pictures.size === looks.length && !pictures.has(''),
    `${pictures.size} of ${looks.length}`,
  );
  await shoot(window, 'all');

  const at = new Date(Date.now() - 600_000).toISOString();
  const list = new SessionList({ onOpen: () => {} });
  list.setSessions([]);
  list.setRemote(
    RemoteRows.from(
      MACHINES.map((machine) => ({
        ...machine,
        sessions: [
          {
            id: `ses_${machine.id}`,
            agent: 'pi',
            folder: 'lotsman',
            label: 'Tidy up the kitchen list',
            updatedAt: at,
            activity: machine.online ? ('running' as const) : undefined,
          },
        ],
      })) as never,
      null,
    ),
  );
  window.set_content(list.widget);
  await pause(300);
  const [needs] = list.widget.measure(Gtk.Orientation.HORIZONTAL, -1);
  check('the list fits the narrowest sidebar', needs <= 260, `needs ${needs} px`);
  await shoot(window, 'list');

  const views: DeviceView[] = MACHINES.map(({ id, name, online }) => ({
    id,
    name,
    rights: ['view'],
    revoked: false,
    connected: online,
    lastSeen: Date.now() - 3_600_000,
    internet: false,
    relayed: false,
    internetState: null,
  }));
  const page = new DevicesPage({
    manager: {
      list: () => ({ devices: views, problem: null }),
      relay: () => ({ relay: null }),
    } as unknown as DeviceManager,
    nodeState: () => 'own' as never,
    look: (id) => MACHINES.find((machine) => machine.id === id)?.look,
  });
  window.set_content(page.page);
  await pause(300);
  await shoot(window, 'page');
  page.dispose();
  loop.quit();
}

main().catch((error: unknown) => {
  print(`FAILED  ${String(error)}`);
  failures += 1;
  loop.quit();
});
await loop.runAsync();
imports.system.exit(failures > 0 ? 1 : 0);
