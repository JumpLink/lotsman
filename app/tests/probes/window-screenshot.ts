/**
 * `lotsman_screenshot` on a window that is mapped and on screen, measured on the real
 * `windowPngBase64`.
 *
 * The case that failed in use: a `Gtk.WidgetPaintable` draws the widget's *cached* render node, and
 * `gtk_widget_queue_draw` drops that cache until the next frame paints. A screenshot taken in that
 * gap (a label changed, a spinner turned, and the compositor has not sent the next frame callback
 * yet) came back as "has drawn nothing yet" although the window was in plain view. The probe opens
 * that gap on purpose with `queue_draw()` and takes the picture inside it, before any frame can run;
 * before the fix, the two gap cases failed and the settled ones passed.
 *
 * Run under a private compositor, never the real desktop:
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/window-screenshot.ts --app gjs --outfile /tmp/window-screenshot.gjs.mjs
 * <werkstatt>/scripts/headless-run -- ./node_modules/.bin/gjsify run /tmp/window-screenshot.gjs.mjs
 * ```
 *
 * Exits 1 when a case fails.
 */
import Adw from '@girs/adw-1';
import Gdk from '@girs/gdk-4.0';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

import { windowPngBase64 } from '../../src/frontends/gui/self-control-host.ts';

Adw.init();
const loop = new GLib.MainLoop(null, false);
const WIDTH = 360;
const HEIGHT = 640;
const SETTLE_MS = 700;

function pause(ms: number): Promise<void> {
  return new Promise((resolve) =>
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => (resolve(), GLib.SOURCE_REMOVE)),
  );
}

/** A window shaped like Lotsman's: a header bar and a body with text, on the phone floor. */
function buildWindow(): { window: Adw.ApplicationWindow; label: Gtk.Label } {
  const app = new Adw.Application({ application_id: 'org.example.ScreenshotProbe' });
  app.register(null);
  const window = new Adw.ApplicationWindow({
    application: app,
    default_width: WIDTH,
    default_height: HEIGHT,
  });
  const label = new Gtk.Label({ label: 'Before', vexpand: true });
  const toolbar = new Adw.ToolbarView();
  toolbar.add_top_bar(new Adw.HeaderBar());
  toolbar.set_content(label);
  window.set_content(toolbar);
  return { window, label };
}

/** Decode the PNG and say whether it has the window's size and any visible pixel at all. */
function inspect(png: string): { width: number; height: number; opaque: boolean } {
  const bytes = GLib.base64_decode(png);
  const texture = Gdk.Texture.new_from_bytes(new GLib.Bytes(bytes));
  const downloader = new Gdk.TextureDownloader(texture);
  downloader.set_format(Gdk.MemoryFormat.R8G8B8A8);
  const [data] = downloader.download_bytes();
  const pixels = data.toArray();
  let opaque = false;
  for (let i = 3; i < pixels.length; i += 4) {
    if (pixels[i] !== 0) {
      opaque = true;
      break;
    }
  }
  return { width: texture.get_width(), height: texture.get_height(), opaque };
}

let failed = 0;
async function check(name: string, take: () => Promise<string>, window: Gtk.Widget): Promise<void> {
  try {
    const shot = inspect(await take());
    const ok = shot.opaque && shot.width >= window.get_width() && shot.height >= window.get_height();
    console.log(`${ok ? 'PASS' : 'FAIL'} ${name}: ${shot.width}x${shot.height}, opaque=${shot.opaque}`);
    if (!ok) failed++;
  } catch (error) {
    failed++;
    console.log(`FAIL ${name}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function main(): Promise<void> {
  const { window, label } = buildWindow();
  window.present();
  await pause(SETTLE_MS);
  if (!window.get_mapped()) throw new Error('the probe window never mapped');

  await check('settled window', () => windowPngBase64(window), window);

  // The gap: the cached node is gone and no frame has painted a new one.
  label.set_label('After');
  window.queue_draw();
  await check('between queue_draw and the next frame', () => windowPngBase64(window), window);

  // A content change that also needs a new allocation: the picture must still come back.
  label.set_label('A longer label that needs a new size request');
  await check('after a resize was queued', () => windowPngBase64(window), window);

  // A window that redraws all the time (a streamed reply): every request lands in some gap.
  let ticks = 0;
  const ticker = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 30, () => {
    label.set_label(`Streaming ${++ticks}`);
    return GLib.SOURCE_CONTINUE;
  });
  for (let i = 0; i < 5; i++) {
    await pause(97);
    label.set_label(`Streaming ${++ticks}`);
    await check(`while redrawing all the time (${i + 1})`, () => windowPngBase64(window), window);
  }
  GLib.source_remove(ticker);

  await pause(SETTLE_MS);
  await check('after the next frame', () => windowPngBase64(window), window);

  // The honest errors stay: an unmapped window is said to be off screen.
  window.set_visible(false);
  try {
    await windowPngBase64(window);
    failed++;
    console.log('FAIL hidden window: a picture came back');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const ok = /no size yet|not on screen/.test(message);
    if (!ok) failed++;
    console.log(`${ok ? 'PASS' : 'FAIL'} hidden window: ${message}`);
  }
  window.close();
}

main()
  .catch((error: unknown) => {
    failed++;
    console.log(`FAIL probe: ${error instanceof Error ? error.message : String(error)}`);
  })
  .finally(() => {
    loop.quit();
    if (failed > 0) console.log(`${failed} case(s) failed`);
    else console.log('all cases passed');
  });
loop.run();
imports.system.exit(failed > 0 ? 1 : 0);
