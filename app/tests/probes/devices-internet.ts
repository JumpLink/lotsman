/**
 * Preferences → Devices, the way over the internet (ADR 0059): before a relay is set up, with one, choosing a
 * lost device and locking it out. Synthetic devices in a throwaway state directory; no relay is asked.
 * `LOTSMAN_PROBE_SHOT=<prefix>` saves `<prefix>-none.png`, `-relay.png`, `-lost.png` and `-lock-out.png`,
 * `LOTSMAN_PROBE_SIZE=<width>x<height>` sets the window.
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/devices-internet.ts --app gjs --outfile app/dist/devices-internet.gjs.mjs
 * <werkstatt>/scripts/headless-run --size 360x780 -- ./node_modules/.bin/gjsify run app/dist/devices-internet.gjs.mjs
 * ```
 * Under `app/dist/`, so that `LANGUAGE=de` finds the German texts.
 */
import '../support/run-folder.ts';

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

import { DeviceList } from '@gjsify/peer';
import { DEVICE_RIGHTS, DeviceManager, allowRights, setInternet } from '@lotsman/core';

import { devicePaths, deviceStore, writeDevices, writePresence } from '../../src/core/devices-state.ts';
import { DevicesPage } from '../../src/frontends/gui/devices-page.ts';
import { initI18n } from '../../src/i18n-gettext.ts';

initI18n();
const [width = 360, height = 780] = (GLib.getenv('LOTSMAN_PROBE_SIZE') ?? '360x780').split('x').map(Number);

const pause = (ms: number) =>
  new Promise<void>((resolve) =>
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => (resolve(), GLib.SOURCE_REMOVE)),
  );

async function shoot(window: Gtk.Window, name: string): Promise<void> {
  const prefix = GLib.getenv('LOTSMAN_PROBE_SHOT');
  if (!prefix) return;
  await pause(700);
  const snapshot = new Gtk.Snapshot();
  new Gtk.WidgetPaintable({ widget: window }).snapshot(snapshot, window.get_width(), window.get_height());
  const node = snapshot.to_node();
  const renderer = window.get_renderer();
  if (node && renderer) renderer.render_texture(node, null).save_to_png(`${prefix}-${name}.png`);
  print(`shot: ${prefix}-${name}.png ${window.get_width()}x${window.get_height()}`);
}

const all = (w: Gtk.Widget, match: (w: Gtk.Widget) => boolean, into: Gtk.Widget[] = []): Gtk.Widget[] => {
  if (match(w)) into.push(w);
  for (let c = w.get_first_child(); c; c = c.get_next_sibling()) all(c, match, into);
  return into;
};

const root = mkdtempSync(join(tmpdir(), 'lotsman-internet-probe-'));
const paths = devicePaths(root);
const store = deviceStore(paths);
const list = new DeviceList();
list.add({ id: 'aaaa1111', name: 'Pixel', fingerprint: 'f1'.repeat(32), publicKey: 'pk1' });
list.add({ id: 'bbbb2222', name: 'Office laptop', fingerprint: 'f2'.repeat(32), publicKey: 'pk2' });
list.add({ id: 'cccc3333', name: 'Home server', fingerprint: 'f3'.repeat(32), publicKey: 'pk3' });
for (const { id } of list.list()) allowRights(list, id, DEVICE_RIGHTS);
writeDevices(paths, list);
const presence = (relayed: boolean) =>
  writePresence(paths, [
    {
      id: 'aaaa1111',
      connected: relayed,
      lastSeen: Date.now(),
      ...(relayed ? { relayed, internet: 'ready' as const } : {}),
    },
    {
      id: 'bbbb2222',
      connected: true,
      lastSeen: Date.now(),
      ...(relayed ? { internet: 'unmet' as const } : {}),
    },
    { id: 'cccc3333', connected: false, lastSeen: Date.now() - 3 * 3600_000 },
  ]);
presence(false);

Adw.init();
const loop = new GLib.MainLoop(null, false);
const window = new Adw.Window({ defaultWidth: width, defaultHeight: height });
window.set_content(new Adw.StatusPage({ title: 'probe' }));
window.present();

void (async () => {
  await pause(300);
  const manager = new DeviceManager({ store, name: () => 'Probe desktop' });
  const open = () => {
    const page = new DevicesPage({ manager, nodeState: () => 'running' });
    const dialog = new Adw.PreferencesDialog({
      title: 'Lotsman',
      contentWidth: 640,
      contentHeight: height - 60,
    });
    dialog.add(page.page);
    dialog.present(window);
    return {
      dialog,
      expand: (index: number) =>
        ((all(dialog, (w) => w instanceof Adw.ExpanderRow)[index] as Adw.ExpanderRow).expanded = true),
      /** Bring the group with the relay into view. */
      down: (by: number) => {
        const scroller = all(dialog, (w) => w instanceof Gtk.ScrolledWindow)[0] as Gtk.ScrolledWindow;
        scroller.vadjustment.value = by;
      },
      close: async () => {
        page.dispose();
        dialog.force_close();
        await pause(400);
      },
    };
  };

  let view = open();
  await pause(500);
  view.down(180);
  await shoot(window, 'none');
  await view.close();

  store.relay!.write({ url: 'wss://relay.example.org', key: 'synthetic' });
  const fresh = store.read().list;
  for (const id of ['aaaa1111', 'bbbb2222']) setInternet(fresh, id, true);
  store.write(fresh);
  presence(true);
  view = open();
  await pause(500);
  await shoot(window, 'relay');
  view.expand(1);
  await pause(400);
  await shoot(window, 'device');
  await view.close();

  view = open();
  await pause(500);
  const lost = all(
    view.dialog,
    (w) => w instanceof Adw.ActionRow && w.activatable,
  ).find((w) => all(w, (c) => c instanceof Gtk.Image && c.iconName === 'dialog-warning-symbolic').length > 0);
  (lost as Adw.ActionRow).activate();
  await shoot(window, 'lost');
  const rows = all(window, (w) => w instanceof Adw.AlertDialog).flatMap((d) =>
    all(d, (w) => w instanceof Adw.ActionRow),
  );
  (rows[0] as Adw.ActionRow).activate();
  await shoot(window, 'lock-out');
  rmSync(root, { recursive: true, force: true });
  loop.quit();
})().catch((error: unknown) => {
  print(`FAILED ${error instanceof Error ? `${error.message}\n${error.stack}` : String(error)}`);
  loop.quit();
});
loop.run();
