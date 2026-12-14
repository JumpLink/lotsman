/**
 * Preferences → Devices (ADR 0030, plan 2.8) at phone width, over a throwaway state directory with
 * synthetic devices: the list (one device expanded), then the page with a pairing code shown.
 * `LOTSMAN_PROBE_SHOT=<prefix>` saves `<prefix>-list.png` and `<prefix>-pair.png`.
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/devices-page.ts --app gjs --outfile /tmp/devices-page.gjs.mjs
 * <werkstatt>/scripts/headless-run --size 360x780 -- ./node_modules/.bin/gjsify run /tmp/devices-page.gjs.mjs
 * ```
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

import { DeviceList } from '@gjsify/peer';
import { DeviceManager, allowRights } from '@lotsman/core';

import { devicePaths, deviceStore, writeDevices, writePresence } from '../../src/core/devices-state.ts';
import { DevicesPage } from '../../src/frontends/gui/devices-page.ts';

const pause = (ms: number) =>
  new Promise<void>((resolve) =>
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => (resolve(), GLib.SOURCE_REMOVE)),
  );

async function shoot(window: Gtk.Window, name: string): Promise<void> {
  const prefix = GLib.getenv('LOTSMAN_PROBE_SHOT');
  if (!prefix) return;
  await pause(600);
  const snapshot = new Gtk.Snapshot();
  new Gtk.WidgetPaintable({ widget: window }).snapshot(snapshot, window.get_width(), window.get_height());
  const node = snapshot.to_node();
  const renderer = window.get_renderer();
  if (node && renderer) renderer.render_texture(node, null).save_to_png(`${prefix}-${name}.png`);
  print(`shot: ${prefix}-${name}.png`);
}

const find = (w: Gtk.Widget, match: (w: Gtk.Widget) => boolean): Gtk.Widget | null => {
  if (match(w)) return w;
  for (let c = w.get_first_child(); c; c = c.get_next_sibling()) {
    const hit = find(c, match);
    if (hit) return hit;
  }
  return null;
};

const root = mkdtempSync(join(tmpdir(), 'lotsman-devices-probe-'));
const paths = devicePaths(root);
const list = new DeviceList();
list.add({ id: 'aaaa1111', name: 'Pixel (phone)', fingerprint: 'f1'.repeat(32), publicKey: 'pk1' });
list.add({ id: 'bbbb2222', name: 'Office laptop', fingerprint: 'f2'.repeat(32), publicKey: 'pk2' });
list.add({ id: 'cccc3333', name: 'Old tablet', fingerprint: 'f3'.repeat(32), publicKey: 'pk3' });
allowRights(list, 'aaaa1111', ['view', 'reply']);
allowRights(list, 'bbbb2222', ['view']);
list.revoke('cccc3333');
writeDevices(paths, list);
writePresence(paths, [
  { id: 'aaaa1111', connected: true, lastSeen: Date.now() },
  { id: 'bbbb2222', connected: false, lastSeen: Date.now() - 3 * 3600_000 },
  { id: 'cccc3333', connected: false, lastSeen: null },
]);

Adw.init();
const loop = new GLib.MainLoop(null, false);
const window = new Adw.Window({ defaultWidth: 360, defaultHeight: 780 });
window.set_content(new Adw.StatusPage({ title: 'probe' }));
window.present();
void (async () => {
  await pause(300);
  const manager = new DeviceManager({
    store: deviceStore(paths),
    name: () => 'Probe desktop',
    addresses: (port) => [`192.168.1.20:${port}`],
  });
  const page = new DevicesPage({ manager, nodeState: () => 'running' });
  const dialog = new Adw.PreferencesDialog({ title: 'Preferences' });
  dialog.add(page.page);
  dialog.present(window);
  await pause(500);
  const expander = find(dialog, (w) => w instanceof Adw.ExpanderRow) as Adw.ExpanderRow | null;
  if (expander) expander.expanded = true;
  await shoot(window, 'list');
  if (expander) expander.expanded = false;
  const show = find(dialog, (w) => w instanceof Gtk.Button && w.label === 'Show code') as Gtk.Button | null;
  show?.emit('clicked');
  await pause(800);
  // Scroll the code into view: the page is longer than the screen.
  const code = find(dialog, (w) => w instanceof Gtk.Picture);
  code?.grab_focus();
  code?.activate_action('list.scroll-to-item', null);
  const scroller = find(dialog, (w) => w instanceof Gtk.ScrolledWindow) as Gtk.ScrolledWindow | null;
  if (scroller) scroller.vadjustment.value = scroller.vadjustment.upper;
  await shoot(window, 'pair');
  page.dispose();
  rmSync(root, { recursive: true, force: true });
  loop.quit();
})().catch((error: unknown) => {
  print(`FAILED ${error instanceof Error ? error.stack : String(error)}`);
  loop.quit();
});
loop.run();
