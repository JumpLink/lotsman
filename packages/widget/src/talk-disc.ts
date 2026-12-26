/**
 * The picture on the talk view's control: an icon over water that moves with the voice.
 *
 * **It must cost almost nothing**, on a phone above all: a frame is a few plain shapes, a timer of its own asks for
 * eight a second at most and never GTK's sixty, and there is no frame at all while nothing moves, the picture is not
 * on screen, nobody can see the window, or animations are switched off.
 */
import Adw from '@girs/adw-1';
import Gdk from '@girs/gdk-4.0';
import GLib from '@girs/glib-2.0';
import GObject from '@girs/gobject-2.0';
import Graphene from '@girs/graphene-1.0';
import Gsk from '@girs/gsk-4.0';
import Gtk from '@girs/gtk-4.0';

import type { TalkMotion } from '@lotsman/core';

/** Between two frames: a voice has to be seen, a wait only has to be alive. 0: none. */
const FRAME_MS: Record<TalkMotion, number> = { still: 0, grey: 0, wait: 1000, hear: 125, speak: 125 };
const WAVE_PARTS = 12;
/** A voice in a quiet room is an RMS of about 0.05 to 0.15. */
const LEVEL_GAIN = 6;

function rgba(text: string): Gdk.RGBA {
  const color = new Gdk.RGBA();
  color.parse(text);
  return color;
}
const GREY = rgba('rgba(128,128,128,0.35)');
const FOAM = rgba('rgba(255,255,255,0.28)');
const DEEP = rgba('rgba(255,255,255,0.18)');
const WHITE = rgba('#ffffff');

export class TalkDisc extends Gtk.Widget {
  static readonly GTypeName = 'LotsmanTalkDisc';

  readonly #size: number;
  readonly #iconName: string;
  /** The icon floats on the water; else it stands and the water moves under it. */
  readonly #floats: boolean;
  #icon: Gtk.IconPaintable | null = null;
  #iconScale = 0;
  #motion: TalkMotion = 'still';
  #level = 0;
  #phase = 0.6;
  #timer = 0;
  #seen = true;
  #frames = 0;

  constructor(size: number, iconName: string, floats: boolean) {
    super({ widthRequest: size, heightRequest: size, halign: Gtk.Align.CENTER, canTarget: false });
    this.#size = size;
    this.#iconName = iconName;
    this.#floats = floats;
    this.connect('map', () => this.#pace());
    this.connect('unmap', () => this.#pace());
  }

  setMotion(motion: TalkMotion): void {
    if (motion === this.#motion) return;
    this.#motion = motion;
    this.#level = 0;
    this.#pace();
    this.queue_draw();
  }

  /** How loud the microphone is (RMS). Drawn with the next frame; it asks for none. */
  setLevel(rms: number): void {
    this.#level = Math.max(Math.min(1, rms * LEVEL_GAIN), this.#level * 0.6);
  }

  setSeen(seen: boolean): void {
    if (seen === this.#seen) return;
    this.#seen = seen;
    this.#pace();
  }

  /** A frame is due; for the probe. */
  get moving(): boolean {
    return this.#timer !== 0;
  }

  /** The frames asked for so far; for the probe. */
  get frames(): number {
    return this.#frames;
  }

  #pace(): void {
    if (this.#timer) GLib.source_remove(this.#timer);
    this.#timer = 0;
    const every = FRAME_MS[this.#motion];
    if (every === 0 || !this.#seen || !animated() || !this.get_mapped()) return;
    this.#timer = GLib.timeout_add(GLib.PRIORITY_LOW, every, () => {
      if (!animated()) {
        this.#timer = 0;
        return GLib.SOURCE_REMOVE;
      }
      this.#frames++;
      this.#phase += 0.45;
      // Nobody tells how loud Lotsman's own voice is: two slow waves on top of each other look like syllables.
      if (this.#motion === 'speak')
        this.#level = 0.45 + 0.35 * Math.sin(this.#phase * 1.3) * Math.cos(this.#phase * 0.4);
      this.queue_draw();
      return GLib.SOURCE_CONTINUE;
    });
  }

  #wave(height: number, amplitude: number, shift: number): Gsk.Path {
    const size = this.#size;
    const path = new Gsk.PathBuilder();
    path.move_to(0, size);
    for (let n = 0; n <= WAVE_PARTS; n++)
      path.line_to(
        (size * n) / WAVE_PARTS,
        height + amplitude * Math.sin(shift + (n / WAVE_PARTS) * Math.PI * 2.2),
      );
    path.line_to(size, size);
    path.close();
    return path.to_path();
  }

  #picture(pixels: number): Gtk.IconPaintable {
    const scale = this.get_scale_factor();
    if (this.#icon === null || scale !== this.#iconScale) {
      this.#iconScale = scale;
      this.#icon = Gtk.IconTheme.get_for_display(this.get_display()).lookup_icon(
        this.#iconName,
        null,
        pixels,
        scale,
        this.get_direction(),
        Gtk.IconLookupFlags.FORCE_SYMBOLIC,
      );
    }
    return this.#icon;
  }

  override vfunc_snapshot(snapshot: Gtk.Snapshot): void {
    const size = this.#size;
    const grey = this.#motion === 'grey';
    const calm = size * 0.018;
    const loud = this.#level * size * 0.045;
    const disc = new Graphene.Rect().init(0, 0, size, size);
    const round = new Gsk.RoundedRect();
    round.init_from_rect(disc, size / 2);
    const winding = Gsk.FillRule.WINDING;
    const icon = Math.round(size * 0.42);
    const lift = this.#floats ? (calm + loud) * Math.sin(this.#phase + Math.PI * 1.1) : 0;

    snapshot.save();
    snapshot.translate(new Graphene.Point({ x: (this.get_width() - size) / 2, y: 0 }));
    snapshot.push_rounded_clip(round);
    snapshot.append_color(grey ? GREY : Adw.StyleManager.get_default().get_accent_color_rgba(), disc);
    snapshot.append_fill(this.#wave(size * 0.66, calm + loud, this.#phase + 1.4), winding, DEEP);
    // Behind an icon that stands, all of the water; an icon that floats sits between the two waves.
    if (!this.#floats) snapshot.append_fill(this.#wave(size * 0.7, calm + loud, this.#phase), winding, FOAM);
    snapshot.save();
    snapshot.translate(new Graphene.Point({ x: (size - icon) / 2, y: size * 0.29 + lift }));
    this.#picture(icon).snapshot_symbolic(snapshot, icon, icon, [grey ? this.get_color() : WHITE]);
    snapshot.restore();
    if (this.#floats) snapshot.append_fill(this.#wave(size * 0.7, calm + loud, this.#phase), winding, FOAM);
    snapshot.pop();
    snapshot.restore();
  }
}

function animated(): boolean {
  return Gtk.Settings.get_default()?.gtkEnableAnimations ?? true;
}

GObject.registerClass({ GTypeName: TalkDisc.GTypeName }, TalkDisc);
