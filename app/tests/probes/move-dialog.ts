/**
 * "Move to Device…" on a phone-wide window (ADR 0040): the real dialog with synthetic devices. No device
 * node and no agent.
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/move-dialog.ts --app gjs --outfile /tmp/move-dialog.gjs.mjs
 * LOTSMAN_PROBE_SHOT=$PWD/shot <werkstatt>/scripts/headless-run -- ./node_modules/.bin/gjsify run /tmp/move-dialog.gjs.mjs
 * ```
 *
 * Checks that the first device that can take the session is chosen, that one lacking a right is there but
 * insensitive with its reason, that Move answers with the choice, that Escape's response answers with
 * nothing, and that without a usable device Move is off. Exits 1 on a failure.
 */
import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

import { askMoveTarget, askOffered, showMoving } from '../../src/frontends/gui/take-over-dialogs.ts';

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
function rows(widget: Gtk.Widget, out: Adw.ActionRow[] = []): Adw.ActionRow[] {
  if (widget instanceof Adw.ActionRow) out.push(widget);
  for (let child = widget.get_first_child(); child; child = child.get_next_sibling()) rows(child, out);
  return out;
}
function shoot(window: Gtk.Window, file: string): void {
  const snapshot = new Gtk.Snapshot();
  new Gtk.WidgetPaintable({ widget: window }).snapshot(snapshot, window.get_width(), window.get_height());
  const node = snapshot.to_node();
  const renderer = window.get_renderer();
  if (node && renderer) renderer.render_texture(node, null).save_to_png(file);
}

const RIGHT =
  'Phone <b>may not</b> take sessions from here. Allow “Take over sessions” for it under Devices.';
const targets = [
  { id: 'dev_phone', name: 'Synthetic phone <i>', problem: RIGHT },
  { id: 'dev_laptop', name: 'Synthetic laptop', problem: null },
  { id: 'dev_server', name: 'Synthetic server', problem: null },
];

const loop = new GLib.MainLoop(null, false);
const win = new Adw.Window({ defaultWidth: 360, defaultHeight: 640, content: new Gtk.Box() });
win.present();

async function run(): Promise<void> {
  await pause(300);
  const first = askMoveTarget(win, 'Synthetic session', 'Pi', targets);
  await pause(600);
  const dialog = win.get_visible_dialog() as Adw.AlertDialog;
  const shown = rows(dialog.extraChild!);
  check('three devices and the round', shown.length === 4, String(shown.length));
  check('the one without the right is greyed', !shown[0]!.sensitive && shown[0]!.subtitle === RIGHT);
  check('its name is text, not markup', !shown[0]!.useMarkup && shown[0]!.title.includes('<i>'));
  check('fits a phone', dialog.get_width() <= 360, String(dialog.get_width()));
  const shot = GLib.getenv('LOTSMAN_PROBE_SHOT');
  if (shot) shoot(win, `${shot}-move.png`);
  (shown[2]!.activatableWidget as Gtk.CheckButton).active = true;
  (shown[3] as Adw.SwitchRow).active = false;
  dialog.emit('response', 'accept');
  const choice = await first;
  check('Move answers the choice', choice?.target.id === 'dev_server' && choice.round === false);
  dialog.force_close();
  await pause(400);

  const second = askMoveTarget(win, 'Synthetic session', 'Pi', targets);
  await pause(400);
  (win.get_visible_dialog() as Adw.AlertDialog).close();
  check('closing moves nothing', (await second) === null);
  await pause(400);

  const third = askMoveTarget(win, 'Synthetic session', 'Pi', targets.slice(0, 1));
  await pause(400);
  const off = win.get_visible_dialog() as Adw.AlertDialog;
  check('no usable device: Move is off', !off.get_response_enabled('accept'));
  off.close();
  await third;
  await pause(400);

  const lapsed = askOffered(win, 'Synthetic laptop', 'Synthetic session', null, 500);
  await pause(300);
  check('an offer is on screen', win.get_visible_dialog() !== null);
  check('its card closes with the reservation, as a no', (await lapsed) === 'decline');
  await pause(400);
  check('and is gone', win.get_visible_dialog() === null);

  const settled = showMoving(win, 'Synthetic laptop');
  await pause(400);
  check('the wait is on screen', win.get_visible_dialog() !== null);
  settled();
  await pause(400);
  check('and gone once it is over', win.get_visible_dialog() === null);
}
run()
  .catch((error: unknown) => check('the probe ran', false, String(error)))
  .finally(() => loop.quit());
loop.run();
if (failures > 0) imports.system.exit(1);
