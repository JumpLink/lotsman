/** The widget that paints `chat-pattern.ts` behind the transcript and lets every click through. */

import Gdk from '@girs/gdk-4.0';
import GLib from '@girs/glib-2.0';
import GObject from '@girs/gobject-2.0';
import Graphene from '@girs/graphene-1.0';
import Gtk from '@girs/gtk-4.0';

import { PATTERN_TILE, patternTileSvg } from './chat-pattern.ts';

const OPACITY = 0.08;

export const ChatBackground = GObject.registerClass(
  { GTypeName: 'LotsmanChatBackground' },
  class ChatBackground extends Gtk.Widget {
    private texture: Gdk.Texture | null = null;
    private textureKey = '';

    constructor() {
      super({ canTarget: false, canFocus: false, hexpand: true, vexpand: true });
    }

    // The foreground colour flips with the scheme, so the pattern follows dark mode untold.
    vfunc_css_changed(change: Gtk.CssStyleChange): void {
      super.vfunc_css_changed(change);
      this.queue_draw();
    }

    private tile(color: Gdk.RGBA): Gdk.Texture | null {
      const css = `rgb(${Math.round(color.red * 255)},${Math.round(color.green * 255)},${Math.round(color.blue * 255)})`;
      if (this.texture && css === this.textureKey) return this.texture;
      try {
        const bytes = new TextEncoder().encode(patternTileSvg(css, OPACITY));
        this.texture = Gdk.Texture.new_from_bytes(GLib.Bytes.new(bytes));
        this.textureKey = css;
      } catch {
        // No SVG loader on this system: a plain background, nothing else changes.
        this.texture = null;
      }
      return this.texture;
    }

    vfunc_snapshot(snapshot: Gtk.Snapshot): void {
      const width = this.get_width();
      const height = this.get_height();
      if (width <= 0 || height <= 0) return;
      const texture = this.tile(this.get_color());
      if (!texture) return;
      const tile = new Graphene.Rect().init(0, 0, PATTERN_TILE, PATTERN_TILE);
      snapshot.push_repeat(new Graphene.Rect().init(0, 0, width, height), tile);
      snapshot.append_texture(texture, tile);
      snapshot.pop();
    }
  },
);
