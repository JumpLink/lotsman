/**
 * The *Device* row on the new-chat card (ADR 0034 amendment §10, plan 4.13), on the real `LotsmanChat`.
 * Synthetic devices only; no agent starts (a new chat starts nothing before its first message).
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/device-row.ts --app gjs --outfile /tmp/device-row.gjs.mjs
 * LOTSMAN_PROBE_SHOT=$PWD/shot <werkstatt>/scripts/headless-run -- ./node_modules/.bin/gjsify run /tmp/device-row.gjs.mjs
 * ```
 *
 * Checks that the row lists this device first with the others' OS and agents, that picking another
 * device hands its index to the host and the row returns to *this device*, and that one entry hides
 * the row. `LOTSMAN_PROBE_WIDTH=1100` for the desktop shot. Exits 1 on a failure.
 */
import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

import { OPENCODE_COMMAND } from '@lotsman/core';
import { LotsmanChat } from '@lotsman/widget';

import { deviceChoices } from '../../src/core/device-choice.ts';

Adw.init();
let failures = 0;
function check(name: string, ok: boolean, detail = ''): void {
  print(`${ok ? 'ok     ' : 'FAILED '} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures += 1;
}
const pause = (ms: number): Promise<void> =>
  new Promise((resolve) =>
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => (resolve(), GLib.SOURCE_REMOVE)),
  );

function find<T extends Gtk.Widget>(widget: Gtk.Widget, test: (w: Gtk.Widget) => w is T): T | null {
  if (test(widget)) return widget;
  for (let child = widget.get_first_child(); child; child = child.get_next_sibling()) {
    const found = find(child, test);
    if (found) return found;
  }
  return null;
}

function shoot(window: Gtk.Window, file: string): void {
  const snapshot = new Gtk.Snapshot();
  new Gtk.WidgetPaintable({ widget: window }).snapshot(snapshot, window.get_width(), window.get_height());
  const node = snapshot.to_node();
  const renderer = window.get_renderer();
  if (node && renderer) renderer.render_texture(node, null).save_to_png(file);
  print(`shot: ${file}`);
}

let devices = deviceChoices(
  'synthetic-desk',
  [
    { id: 'dev_laptop', name: 'Synthetic laptop', online: true },
    { id: 'dev_phone', name: 'Synthetic phone', online: false },
    { id: 'dev_server', name: 'Synthetic server', online: true },
  ],
  (id) =>
    id === 'dev_laptop'
      ? { os: 'linux', form: 'laptop' as const, agents: [{ label: 'opencode' }, { label: 'pi' }] }
      : null,
);
const picked: number[] = [];

function main(): void {
  const app = new Adw.Application({ applicationId: 'eu.jumplink.Lotsman.ProbeDeviceRow' });
  const narrow = (GLib.getenv('LOTSMAN_PROBE_WIDTH') ?? '360') === '360';
  const window = new Adw.ApplicationWindow({ defaultWidth: narrow ? 360 : 1100, defaultHeight: 720 });
  const chat = new LotsmanChat({
    agent: OPENCODE_COMMAND,
    newChat: { cwd: '/tmp', home: null },
    newChatDevices: () => devices,
    onNewChatDevice: (index) => picked.push(index),
  });
  window.content = chat;
  const prefix = GLib.getenv('LOTSMAN_PROBE_SHOT');
  app.connect('activate', () => {
    window.set_application(app);
    window.present();
    void (async () => {
      chat.newChat();
      await pause(600);
      const row = find(chat, (w): w is Adw.ComboRow => w instanceof Adw.ComboRow && w.title === 'Device');
      check('the card has a Device row', row !== null && row.is_visible());
      check('this device is first and chosen', row?.selected === 0 && row.subtitle === 'synthetic-desk');
      const model = row?.model as Gtk.StringList | undefined;
      check(
        'online devices follow, offline left out',
        model?.get_n_items() === 3 && model.get_string(1) === 'Synthetic laptop',
      );
      if (prefix) shoot(window, `${prefix}.png`);
      if (row) row.selected = 1;
      await pause(100);
      check('picking a device hands its index to the host', picked.join() === '1', picked.join());
      check('the row returns to this device', row?.selected === 0);
      devices = devices.slice(0, 1);
      chat.refreshNewChatDevices();
      await pause(100);
      const after = find(chat, (w): w is Adw.ComboRow => w instanceof Adw.ComboRow && w.title === 'Device');
      check('one entry hides the row', after === null || !after.is_visible());
      app.quit();
    })();
  });
  app.run([]);
}

main();
if (failures > 0) imports.system.exit(1);
