/**
 * Preferences → Devices (ADR 0030, plan 2.8) at phone width, over a throwaway state directory with
 * synthetic devices: the list (one device expanded), then the page with a pairing code shown, then the
 * scan view (ADR 0033) with a synthetic frame, then a still picture of a synthetic pairing code read
 * through the real GStreamer pipeline, once with `zbar` (when installed) and once with `decodeQr`.
 * `LOTSMAN_PROBE_SHOT=<prefix>` saves `<prefix>-list.png`, `<prefix>-pair.png`, `<prefix>-scan.png`
 * and `<prefix>-scan-confirm.png`. No camera is used.
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/devices-page.ts --app gjs --outfile /tmp/devices-page.gjs.mjs
 * <werkstatt>/scripts/headless-run --size 360x780 -- ./node_modules/.bin/gjsify run /tmp/devices-page.gjs.mjs
 * ```
 */
import '../support/run-folder.ts';

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import Adw from '@girs/adw-1';
import GdkPixbuf from '@girs/gdkpixbuf-2.0';
import Gio from '@girs/gio-2.0';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

import { DeviceList } from '@gjsify/peer';
import { DeviceManager, allowRights, encodeQr, qrPixels } from '@lotsman/core';

import { devicePaths, deviceStore, writeDevices, writePresence } from '../../src/core/devices-state.ts';
import { DevicesPage } from '../../src/frontends/gui/devices-page.ts';
import {
  decodeFile,
  gstFrameSource,
  systemQrScanner,
  scanWithCamera,
  type FrameSource,
  type QrScanner,
} from '../../src/frontends/gui/qr-scanner.ts';

const PAIRING =
  'gjsify-peer:1?app=eu.jumplink.Lotsman&id=abcdefghijklmnopqrstuvwxyz&fp=' +
  '0123456789abcdef'.repeat(4) +
  '&s=AAECAwQFBgcICQoLDA0ODw&n=Test%20phone&a=192.0.2.7%3A4242';

/** A grey camera-like frame with the code in the middle, RGBA. */
function syntheticFrame(): { width: number; height: number; data: Uint8Array } {
  const code = qrPixels(encodeQr(PAIRING, 'L'), 5, 4);
  const width = 640;
  const height = 480;
  const data = new Uint8Array(width * height * 4);
  const left = (width - code.width) >> 1;
  const top = (height - code.width) >> 1;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const inside = x >= left && y >= top && x < left + code.width && y < top + code.width;
      const v = inside ? code.pixels[(y - top) * code.width + (x - left)]! : 90 + ((x + y) >> 4);
      data.set([v, v, v, 255], (y * width + x) * 4);
    }
  return { width, height, data };
}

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
  const stillPng = join(root, 'code.png');
  const frame = syntheticFrame();
  GdkPixbuf.Pixbuf.new_from_bytes(
    new GLib.Bytes(frame.data),
    GdkPixbuf.Colorspace.RGB,
    true,
    8,
    frame.width,
    frame.height,
    frame.width * 4,
  ).savev(stillPng, 'png', [], []);
  const still = (zbar: boolean) =>
    gstFrameSource(`filesrc location=${stillPng} ! pngdec ! imagefreeze`, { zbar });
  const scanner: QrScanner = {
    cameraProblem: async () => null,
    openCamera: async () => still(true),
    scanFile: async () => ({ text: null, dismissed: true }),
  };
  const page = new DevicesPage({ manager, nodeState: () => 'running', scanner });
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

  // The scan view with a frame that is never read: what the person sees while aiming.
  const aiming: FrameSource = {
    decodesHere: false,
    poll: () => ({ frame: syntheticFrame() }),
    stop: () => undefined,
  };
  const pending = scanWithCamera(page.page, async () => aiming);
  await pause(800);
  await shoot(window, 'scan');
  const open = find(
    window,
    (w) => w instanceof Adw.Dialog && w.title === 'Scan QR code',
  ) as Adw.Dialog | null;
  open?.close();
  print(`aiming closed: ${String(await pending)}`);

  // The real pipeline over a still picture: with zbar if installed, then with decodeQr.
  for (const zbar of [true, false]) {
    const text = await scanWithCamera(page.page, async () => still(zbar));
    print(
      `pipeline zbar=${zbar}: ${text === PAIRING ? 'read the pairing code' : `MISMATCH ${String(text)}`}`,
    );
  }
  // A picture file, as the file chooser would hand it over.
  print(
    `file: ${decodeFile(Gio.File.new_for_path(stillPng)) === PAIRING ? 'read the pairing code' : 'MISMATCH'}`,
  );
  print(`this session's camera: ${(await systemQrScanner().cameraProblem()) ?? 'usable'}`);
  // The scan button: a pairing code goes into the field and waits for the person.
  const scanButton = find(
    dialog,
    (w) => w instanceof Gtk.Button && w.tooltipText === 'Scan QR code',
  ) as Gtk.Button | null;
  scanButton?.emit('clicked');
  await pause(1500);
  await shoot(window, 'scan-confirm');
  page.dispose();
  rmSync(root, { recursive: true, force: true });
  loop.quit();
})().catch((error: unknown) => {
  print(`FAILED ${error instanceof Error ? error.stack : String(error)}`);
  loop.quit();
});
loop.run();
