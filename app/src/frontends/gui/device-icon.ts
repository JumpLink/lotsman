/**
 * A paired device's picture: the outline of its form with its system's sign in it, so that a Linux phone, a
 * Mac and a server are told apart at a glance. Drawn from paths, since an icon theme has no such pictures and
 * the development build is one file without icons beside it. It takes the text colour, like a symbolic icon.
 */

import GObject from '@girs/gobject-2.0';
import Graphene from '@girs/graphene-1.0';
import Gsk from '@girs/gsk-4.0';
import Gtk from '@girs/gtk-4.0';

import { deviceLookLabel, type DeviceForm, type DeviceLook } from '@lotsman/core';

/** All drawings are this high; each is as wide as its form. */
const HEIGHT = 16;

interface Outline {
  readonly width: number;
  readonly path: string;
  /** Where the sign's middle goes, and how large it is there. */
  readonly sign: { readonly x: number; readonly y: number; readonly scale: number };
}

const OUTLINES: Readonly<Record<DeviceForm, Outline>> = {
  desktop: {
    width: 20,
    path: 'M3 0.5h14a2 2 0 0 1 2 2v8a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2v-8a2 2 0 0 1 2 -2zM3.2 2h13.6a0.7 0.7 0 0 1 0.7 0.7v7.6a0.7 0.7 0 0 1 -0.7 0.7h-13.6a0.7 0.7 0 0 1 -0.7 -0.7v-7.6a0.7 0.7 0 0 1 0.7 -0.7zM8 12.5h4v1.5h2a.75 .75 0 0 1 0 1.5h-8a.75 .75 0 0 1 0 -1.5h2z',
    sign: { x: 10, y: 6.6, scale: 1 },
  },
  laptop: {
    width: 20,
    path: 'M3.8 1h12.4a1.8 1.8 0 0 1 1.8 1.8v7.7a1.8 1.8 0 0 1 -1.8 1.8h-12.4a1.8 1.8 0 0 1 -1.8 -1.8v-7.7a1.8 1.8 0 0 1 1.8 -1.8zM3.9 2.4h12.2a0.5 0.5 0 0 1 0.5 0.5v7.5a0.5 0.5 0 0 1 -0.5 0.5h-12.2a0.5 0.5 0 0 1 -0.5 -0.5v-7.5a0.5 0.5 0 0 1 0.5 -0.5zM1.35 13.2h17.3a0.85 0.85 0 0 1 0.85 0.85v0a0.85 0.85 0 0 1 -0.85 0.85h-17.3a0.85 0.85 0 0 1 -0.85 -0.85v-0a0.85 0.85 0 0 1 0.85 -0.85z',
    sign: { x: 10, y: 6.75, scale: 0.92 },
  },
  phone: {
    width: 12,
    path: 'M3.2 0h5.6a2.2 2.2 0 0 1 2.2 2.2v11.6a2.2 2.2 0 0 1 -2.2 2.2h-5.6a2.2 2.2 0 0 1 -2.2 -2.2v-11.6a2.2 2.2 0 0 1 2.2 -2.2zM3.4 1.4h5.2a1 1 0 0 1 1 1v11.2a1 1 0 0 1 -1 1h-5.2a1 1 0 0 1 -1 -1v-11.2a1 1 0 0 1 1 -1z',
    sign: { x: 6, y: 8, scale: 0.88 },
  },
  tablet: {
    width: 16,
    path: 'M3 0h10a2 2 0 0 1 2 2v12a2 2 0 0 1 -2 2h-10a2 2 0 0 1 -2 -2v-12a2 2 0 0 1 2 -2zM3.2 1.4h9.6a0.8 0.8 0 0 1 0.8 0.8v11.6a0.8 0.8 0 0 1 -0.8 0.8h-9.6a0.8 0.8 0 0 1 -0.8 -0.8v-11.6a0.8 0.8 0 0 1 0.8 -0.8z',
    sign: { x: 8, y: 8, scale: 1 },
  },
  server: {
    width: 16,
    path: 'M2.4 0h11.2a1.4 1.4 0 0 1 1.4 1.4v1.4a1.4 1.4 0 0 1 -1.4 1.4h-11.2a1.4 1.4 0 0 1 -1.4 -1.4v-1.4a1.4 1.4 0 0 1 1.4 -1.4zM2.7 2.1a.7 .7 0 1 0 1.4 0a.7 .7 0 1 0-1.4 0zM5.2 2.1a.7 .7 0 1 0 1.4 0a.7 .7 0 1 0-1.4 0zM2.8 5.2h10.4a1.8 1.8 0 0 1 1.8 1.8v7.2a1.8 1.8 0 0 1 -1.8 1.8h-10.4a1.8 1.8 0 0 1 -1.8 -1.8v-7.2a1.8 1.8 0 0 1 1.8 -1.8zM3 6.6h10a0.6 0.6 0 0 1 0.6 0.6v6.8a0.6 0.6 0 0 1 -0.6 0.6h-10a0.6 0.6 0 0 1 -0.6 -0.6v-6.8a0.6 0.6 0 0 1 0.6 -0.6z',
    sign: { x: 8, y: 10.65, scale: 0.88 },
  },
};

/** Signs around 0,0, by `process.platform`. Another system has the outline alone. */
const SIGNS: Readonly<Record<string, string>> = {
  linux:
    'M0-3.900c-1.100 0-1.700.8-1.700 1.900c0 1.100-1.300 2.100-1.300 3.800c0 .3 0 .6.100.8l-.6.9c0 .4 1.500.6 2.100.3c.4.1.9.2 1.400.2s1-.1 1.400-.2c.6.300 2.100.1 2.100-.3l-.6-.9c.1-.2.100-.5.100-.8c0-1.700-1.300-2.700-1.300-3.800c0-1.100-.6-1.900-1.700-1.900zM0-1.300c.9 0 1.700 1.800 1.700 3c0 .9-.8 1.300-1.700 1.300s-1.700-.4-1.700-1.300c0-1.200.8-3 1.700-3z',
  darwin:
    'M1.9 .2c0-.9.6-1.4 .9-1.6c-.5-.7-1.2-.8-1.5-.8c-.6 0-1.1.4-1.4.4c-.3 0-.8-.4-1.3-.4c-1 0-2 .8-2 2.4c0 1.700 1.200 3.500 2.100 3.500c.5 0 .7-.3 1.300-.3c.6 0 .7.3 1.300.3c.7 0 1.400-1.100 1.700-2.100c-.8-.3-1.100-.9-1.100-1.400zM.8-2.600c.4-.5.500-1 .500-1.500c-.9.1-1.600.8-1.500 1.700c.4 0 .8 0 1-.2z',
  win32:
    'M-2.8 -3h2.3000000000000003a0.2 0.2 0 0 1 0.2 0.2v2.3000000000000003a0.2 0.2 0 0 1 -0.2 0.2h-2.3000000000000003a0.2 0.2 0 0 1 -0.2 -0.2v-2.3000000000000003a0.2 0.2 0 0 1 0.2 -0.2zM0.5 -3h2.3000000000000003a0.2 0.2 0 0 1 0.2 0.2v2.3000000000000003a0.2 0.2 0 0 1 -0.2 0.2h-2.3000000000000003a0.2 0.2 0 0 1 -0.2 -0.2v-2.3000000000000003a0.2 0.2 0 0 1 0.2 -0.2zM-2.8 0.3h2.3000000000000003a0.2 0.2 0 0 1 0.2 0.2v2.3000000000000003a0.2 0.2 0 0 1 -0.2 0.2h-2.3000000000000003a0.2 0.2 0 0 1 -0.2 -0.2v-2.3000000000000003a0.2 0.2 0 0 1 0.2 -0.2zM0.5 0.3h2.3000000000000003a0.2 0.2 0 0 1 0.2 0.2v2.3000000000000003a0.2 0.2 0 0 1 -0.2 0.2h-2.3000000000000003a0.2 0.2 0 0 1 -0.2 -0.2v-2.3000000000000003a0.2 0.2 0 0 1 0.2 -0.2z',
};

const parsed = new Map<string, Gsk.Path | null>();
function pathOf(text: string): Gsk.Path | null {
  let path = parsed.get(text);
  if (path === undefined) parsed.set(text, (path = Gsk.Path.parse(text)));
  return path;
}

const DeviceIcon = GObject.registerClass(
  { GTypeName: 'LotsmanDeviceIcon' },
  class DeviceIcon extends Gtk.Widget {
    private look: DeviceLook | null = null;
    private size = HEIGHT;

    present(look: DeviceLook | undefined, size: number): void {
      this.look = look ?? null;
      this.size = size;
      this.queue_resize();
    }

    vfunc_measure(orientation: Gtk.Orientation): [number, number, number, number] {
      const { width } = OUTLINES[this.look?.form ?? 'desktop'];
      const wanted =
        orientation === Gtk.Orientation.HORIZONTAL ? Math.ceil((width * this.size) / HEIGHT) : this.size;
      return [wanted, wanted, -1, -1];
    }

    // The text colour flips with the scheme and with `dim-label`.
    vfunc_css_changed(change: Gtk.CssStyleChange): void {
      super.vfunc_css_changed(change);
      this.queue_draw();
    }

    vfunc_snapshot(snapshot: Gtk.Snapshot): void {
      const { width, path, sign } = OUTLINES[this.look?.form ?? 'desktop'];
      const scale = this.size / HEIGHT;
      const color = this.get_color();
      const at = (x: number, y: number): Graphene.Point => new Graphene.Point({ x, y });
      snapshot.translate(at((this.get_width() - width * scale) / 2, (this.get_height() - this.size) / 2));
      snapshot.scale(scale, scale);
      const outline = pathOf(path);
      if (outline) snapshot.append_fill(outline, Gsk.FillRule.EVEN_ODD, color);
      const os = this.look?.os ?? '';
      const drawing = Object.hasOwn(SIGNS, os) ? pathOf(SIGNS[os]!) : null;
      if (!drawing) return;
      snapshot.translate(at(sign.x, sign.y));
      snapshot.scale(sign.scale, sign.scale);
      snapshot.append_fill(drawing, Gsk.FillRule.EVEN_ODD, color);
    }
  },
);

/** The picture of a device, `size` px high. One nobody has heard from yet is a plain computer. */
export function deviceIcon(look: DeviceLook | undefined, size = HEIGHT): Gtk.Widget {
  const icon = new DeviceIcon({
    halign: Gtk.Align.CENTER,
    valign: Gtk.Align.CENTER,
    canTarget: false,
    // What it shows is said in words beside it or in the tooltip.
    accessibleRole: Gtk.AccessibleRole.PRESENTATION,
  });
  icon.present(look, size);
  return icon;
}

/** The same for a row's start: as wide as the widest form, so that the names below each other line up. */
export function deviceRowIcon(look: DeviceLook | undefined, size = 24): Gtk.Widget {
  const icon = deviceIcon(look, size);
  icon.widthRequest = Math.ceil(
    (Math.max(...Object.values(OUTLINES).map(({ width }) => width)) * size) / HEIGHT,
  );
  return icon;
}

/** The device's name and what it is: `workbench, Linux computer`. */
export const namedDevice = (name: string, look: DeviceLook | undefined): string =>
  look ? `${name}, ${deviceLookLabel(look)}` : name;
