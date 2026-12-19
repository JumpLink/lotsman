/**
 * Is lotsman's `FailureDialog` laid out like a plain `Adw.AlertDialog`?
 *
 * The defect this probe caught: the failure dialog and the sign-in dialog passed
 * `cssClasses: ['lotsman-…']` to the `Adw.AlertDialog` constructor. That property *replaces* the
 * class list, and libadwaita's own `alert` class — the one every `dialog.alert …` rule in its
 * stylesheet hangs on — went with it. The dialog lost its padding, the heading sat on the sheet's
 * top edge and the buttons lost their spacing. Neither Priel nor lotsman's CSS providers were
 * involved: the probe prints the same numbers with each of them installed (`PROBE_CSS`).
 *
 * Presents a plain alert dialog and then the real `FailureDialog` over one window, and prints where
 * each heading, body and button sits relative to the dialog's sheet.
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/alert-dialog-style.ts --app gjs --outfile /tmp/alert-dialog-style.gjs.mjs
 * for css in none widget app accent all; do
 *   PROBE_CSS=$css <werkstatt>/scripts/headless-run -- ./node_modules/.bin/gjsify run /tmp/alert-dialog-style.gjs.mjs
 * done
 * ```
 *
 * Measured on GTK 4.22 / libadwaita 1.10, before the fix: plain heading at y=32, failure-dialog
 * heading at y=0 and no `alert` class. After: both at y=32. Exits 1 when the two differ.
 */
import Adw from '@girs/adw-1';
import Gdk from '@girs/gdk-4.0';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

import { FailureDialog } from '../../../packages/widget/src/failure-dialog.ts';
import { installWidgetCss } from '../../../packages/widget/src/css.ts';
import { accentCss } from '../../src/frontends/gui/accent.ts';
import { APP_CSS } from '../../src/frontends/gui/css.ts';

Adw.init();
const variant = GLib.getenv('PROBE_CSS') ?? 'none';
const display = Gdk.Display.get_default();
if (!display) throw new Error('no display');

function addCss(css: string): void {
  const provider = new Gtk.CssProvider();
  provider.load_from_string(css);
  Gtk.StyleContext.add_provider_for_display(display!, provider, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION);
}
if (variant === 'widget' || variant === 'all') installWidgetCss();
if (variant === 'app' || variant === 'all') addCss(APP_CSS);
if (variant === 'accent' || variant === 'all') addCss(accentCss('#2190a4', '#00777f'));

const loop = new GLib.MainLoop(null, false);
const win = new Adw.Window({ defaultWidth: 600, defaultHeight: 500 });
win.present();

function all(widget: Gtk.Widget, acc: Gtk.Widget[] = []): Gtk.Widget[] {
  acc.push(widget);
  for (let c = widget.get_first_child(); c; c = c.get_next_sibling()) all(c, acc);
  return acc;
}

/** The open dialog over `win`, its classes, and the heading's offset from its sheet. */
function measure(name: string): { headingY: number; alert: boolean; dialog: Adw.Dialog } {
  const dialog = win.get_visible_dialog();
  if (!dialog) throw new Error(`${name}: no dialog on screen`);
  const widgets = all(dialog);
  const sheet = widgets.find((w) => w.get_css_name() === 'sheet');
  if (!sheet) throw new Error(`${name}: no sheet`);
  console.log(`[${variant}] ${name}: classes=${dialog.get_css_classes().join(',')}`);
  let headingY = Number.NaN;
  for (const w of widgets) {
    if (!(w instanceof Gtk.Label) || w.get_width() === 0) continue;
    const [, r] = w.compute_bounds(sheet);
    if (w.has_css_class('title-2')) headingY = r.get_y();
    console.log(`  label "${w.label}" x=${r.get_x().toFixed(0)} y=${r.get_y().toFixed(0)}`);
  }
  return { headingY, alert: dialog.has_css_class('alert'), dialog };
}

const plain = new Adw.AlertDialog({ heading: 'Heading text', body: 'Body text here' });
plain.add_response('close', 'Close');
plain.present(win);

let status = 0;
const SETTLE_MS = 1500;
GLib.timeout_add(GLib.PRIORITY_DEFAULT, SETTLE_MS, () => {
  const reference = measure('plain');
  reference.dialog.force_close();
  new FailureDialog().show(
    { heading: 'Heading text', body: 'Body text here', command: null, action: null } as never,
    win,
  );
  GLib.timeout_add(GLib.PRIORITY_DEFAULT, SETTLE_MS, () => {
    const failure = measure('FailureDialog');
    if (!failure.alert || failure.headingY !== reference.headingY) {
      console.log(
        `  FAIL: heading y=${failure.headingY} (plain ${reference.headingY}), alert class ${failure.alert}`,
      );
      status = 1;
    } else console.log('  ok');
    loop.quit();
    return GLib.SOURCE_REMOVE;
  });
  return GLib.SOURCE_REMOVE;
});
loop.run();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
(globalThis as any).imports?.system?.exit(status);
