/**
 * The running turn's line under the newest message: three dots like a messenger's "is typing", the
 * sentence and how long the turn has run.
 *
 * **Stepped, not animated.** A spinner draws 60 frames a second and every frame walks the whole
 * transcript, for as long as the agent works (docs/surface-rules.md, "Motion costs a whole frame").
 * The dots change with the clock's own timer, twice a second, and only while the line is mapped.
 */
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

import { workingElapsed } from '@lotsman/core';

import { CSS } from './css.ts';

/** How often the dots step. Two steps are one second, so the clock never skips one. */
const STEP_MS = 500;
const DOTS = 3;

/**
 * What the line shows besides its sentence: `working` the dots and the clock, the others nothing. `silent`
 * is a turn that gave no sign for minutes: it must not look busy, and its clock counts on unseen.
 */
export type NoteKind = 'working' | 'silent' | 'still';

export class WorkingNote {
  readonly widget = new Gtk.Box({ spacing: 8, cssClasses: [CSS.turnNote] });
  // Nothing for a screen reader: the sentence says it.
  readonly #dots = new Gtk.Box({
    spacing: 4,
    valign: Gtk.Align.CENTER,
    visible: false,
    accessibleRole: Gtk.AccessibleRole.PRESENTATION,
  });
  readonly #text = new Gtk.Label({ xalign: 0, wrap: true, cssClasses: ['dim-label', 'caption'] });
  readonly #clock = new Gtk.Label({ visible: false, cssClasses: ['numeric', 'dim-label', 'caption'] });
  #since = 0;
  #counting = false;
  #step = 0;
  #timer = 0;

  constructor() {
    for (let n = 0; n < DOTS; n++) {
      this.#dots.append(
        new Gtk.Box({
          cssClasses: [CSS.workingDot],
          accessibleRole: Gtk.AccessibleRole.PRESENTATION,
        }),
      );
    }
    this.widget.append(this.#dots);
    this.widget.append(this.#text);
    this.widget.append(this.#clock);
    this.#light();
    this.widget.connect('map', () => this.#run());
    this.widget.connect('unmap', () => this.#halt());
  }

  get text(): string {
    return this.#text.label;
  }

  set(text: string, kind: NoteKind): void {
    const counting = kind !== 'still';
    if (counting && !this.#counting) this.#since = GLib.get_monotonic_time();
    this.#counting = counting;
    this.#text.label = text;
    this.#dots.visible = kind === 'working';
    this.#clock.visible = kind === 'working';
    this.#run();
  }

  #run(): void {
    if (!this.#clock.visible || !this.widget.get_mapped()) return this.#halt();
    this.#showClock();
    if (this.#timer) return;
    this.#timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, STEP_MS, () => {
      this.#showClock();
      if (Gtk.Settings.get_default()?.gtkEnableAnimations !== false) {
        this.#step = (this.#step + 1) % DOTS;
        this.#light();
      }
      return GLib.SOURCE_CONTINUE;
    });
  }

  #halt(): void {
    if (this.#timer) GLib.source_remove(this.#timer);
    this.#timer = 0;
  }

  #showClock(): void {
    const now = workingElapsed((GLib.get_monotonic_time() - this.#since) / 1000);
    if (this.#clock.label !== now) this.#clock.label = now;
  }

  #light(): void {
    let n = 0;
    for (let dot = this.#dots.get_first_child(); dot; dot = dot.get_next_sibling(), n++) {
      if (n === this.#step) dot.add_css_class(CSS.workingDotLit);
      else dot.remove_css_class(CSS.workingDotLit);
    }
  }
}
