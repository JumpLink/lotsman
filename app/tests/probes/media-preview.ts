/**
 * The media previews and the viewer, drawn for real: a synthetic picture under a tool row, then the
 * viewer opened on it, then zoomed in by its button. Writes three PNGs and prints what it saw.
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/media-preview.ts --app gjs --outfile /tmp/media-preview.gjs.mjs
 * ./scripts/headless-run --size 360x740 -- ./node_modules/.bin/gjsify run /tmp/media-preview.gjs.mjs /tmp/mp
 * ```
 *
 * The picture is drawn here (a gradient with a grid), never a real screenshot: fixtures are synthetic.
 */
import Adw from '@girs/adw-1';
import GdkPixbuf from '@girs/gdkpixbuf-2.0';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

import { buildMediaStrip, presentMediaViewer, type MediaRef } from '@lotsman/widget';

Adw.init();

const out = ARGV[0] ?? '/tmp/media-preview';
const dir = GLib.dir_make_tmp('lotsman-media-XXXXXX');
const path = `${dir}/grid.png`;
const pixbuf = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, false, 8, 1080, 1600);
pixbuf.fill(0x3584e4ff);
for (let y = 0; y < 1600; y += 100) pixbuf.new_subpixbuf(0, y, 1080, 4).fill(0xffffffff);
for (let x = 0; x < 1080; x += 100) pixbuf.new_subpixbuf(x, 0, 4, 1600).fill(0xffffffff);
pixbuf.savev(path, 'png', [], []);

const refs: MediaRef[] = [
  { path, kind: 'image', name: 'grid.png' },
  { path: `${dir}/clip.webm`, kind: 'video', name: 'clip.webm' },
];
GLib.file_set_contents(`${dir}/clip.webm`, 'synthetic');

function find(widget: Gtk.Widget, test: (w: Gtk.Widget) => boolean): Gtk.Widget | null {
  if (test(widget)) return widget;
  for (let child = widget.get_first_child(); child; child = child.get_next_sibling()) {
    const hit = find(child, test);
    if (hit) return hit;
  }
  return null;
}

const app = new Adw.Application({ applicationId: 'eu.jumplink.Lotsman.MediaProbe' });
app.connect('activate', () => {
  const window = new Adw.ApplicationWindow({ application: app, defaultWidth: 360, defaultHeight: 740 });
  const box = new Gtk.Box({
    orientation: Gtk.Orientation.VERTICAL,
    spacing: 8,
    marginTop: 12,
    marginStart: 12,
  });
  box.append(new Gtk.Label({ label: 'Read /tmp/grid.png', xalign: 0 }));
  const strip = buildMediaStrip(refs);
  if (strip) box.append(strip);
  window.set_content(box);
  window.present();

  const shot = (name: string): void => {
    const paintable = new Gtk.WidgetPaintable({ widget: window });
    const snapshot = new Gtk.Snapshot();
    paintable.snapshot(snapshot, window.get_width(), window.get_height());
    const node = snapshot.to_node();
    const renderer = window.get_renderer();
    if (node && renderer) renderer.render_texture(node, null).save_to_png(`${out}-${name}.png`);
    print(`wrote ${out}-${name}.png`);
  };
  const later = (ms: number, step: () => void): void => {
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
      step();
      return GLib.SOURCE_REMOVE;
    });
  };
  later(1500, () => {
    shot('strip');
    presentMediaViewer(window, refs[0]!);
    later(1500, () => {
      shot('viewer');
      const zoomIn = find(window, (w) => w instanceof Gtk.Button && w.get_tooltip_text() === 'Zoom In');
      print(`zoom-in button found: ${zoomIn !== null}`);
      for (let i = 0; i < 4; i++) (zoomIn as Gtk.Button | null)?.emit('clicked');
      later(800, () => {
        shot('zoomed');
        app.quit();
      });
    });
  });
});
app.run([]);
