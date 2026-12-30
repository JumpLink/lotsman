/**
 * The sliders of a fragment and what they give (ADR 0065). The results follow the finger, without the agent.
 *
 * **A finger that goes up or down scrolls the chat**, also when it starts on a slider. `Gtk.Scale` takes every touch on
 * its knob and jumps to every other one, so its own gestures are off, and one of ours waits until the finger has
 * decided (`touchIntent`). A mouse moves the knob at once, and the arrow keys are GTK's.
 *
 * **Drawn only when a value changes**: nothing here runs by itself, and GTK draws once per frame at most.
 */

import Gdk from '@girs/gdk-4.0';
import Gtk from '@girs/gtk-4.0';

import {
  _,
  nearestStep,
  shownAmount,
  shownSlider,
  sliderResults,
  touchIntent,
  type Slider,
  type SlidersBlock,
} from '@lotsman/core';

import { CSS } from './css.ts';
import { AnswerButton, answerNote, noteOf, type AnswerState } from './fragment-buttons.ts';
import { buildFigure, figuresBox } from './fragment-card.ts';
import { switchOff, withoutWheel, words } from './fragment-form.ts';

/** A value up to this length stands beside its label, a longer one on a line of its own. */
const VALUE_BESIDE_CHARS = 10;

interface Row {
  readonly box: Gtk.Box;
  set(value: string): void;
}

export class FragmentSliders {
  readonly widget = new Gtk.Box({
    orientation: Gtk.Orientation.VERTICAL,
    spacing: 8,
    accessibleRole: Gtk.AccessibleRole.GROUP,
    cssClasses: [CSS.fragmentInset],
  });
  readonly #block: SlidersBlock;
  readonly #draft: string[];
  readonly #results: (values: readonly string[]) => readonly number[];
  readonly #rows: readonly Row[];
  readonly #shown: readonly Gtk.Label[];
  readonly #send = new AnswerButton(_('Send'));
  readonly #note = answerNote();
  #open = true;

  /** `hold`: a slider is being moved, so what is under the finger has to stay there. */
  constructor(
    block: SlidersBlock,
    title: string,
    draft: string[],
    onAnswer: (values: readonly string[]) => void,
    hold: (moving: boolean) => void,
  ) {
    this.#block = block;
    this.#draft = draft;
    this.#results = sliderResults(block);
    this.widget.update_property([Gtk.AccessibleProperty.LABEL], [title]);
    this.#rows = block.items.map((slider, index) => {
      const row = buildSlider(
        slider,
        draft[index]!,
        (value) => {
          draft[index] = value;
          this.#calculate();
        },
        hold,
      );
      this.widget.append(row.box);
      return row;
    });
    const results = figuresBox();
    this.#shown = block.results.map(({ label }) => {
      const { widget, value } = buildFigure({ label, value: '' });
      results.append(widget);
      return value;
    });
    this.widget.append(results);
    this.#calculate();
    if (!block.send) return;
    this.#send.widget.halign = Gtk.Align.START;
    this.#send.widget.connect('clicked', () => {
      if (this.#open) onAnswer([...draft]);
    });
    this.widget.append(this.#send.widget);
    this.widget.append(this.#note);
  }

  update(state: AnswerState): void {
    // Those that are only there to try out can be tried out wherever they are read.
    if (!this.#block.send) return;
    this.#open = state.kind === 'open';
    const note = noteOf(state);
    const sent = state.kind === 'answered' || state.kind === 'waiting';
    if (sent) this.#rows.forEach((row, index) => row.set(state.values[index] ?? this.#draft[index]!));
    // Where the person cannot write they can still calculate.
    for (const { box } of this.#rows) box.sensitive = !sent;
    if (sent) this.widget.add_css_class(CSS.formSent);
    else this.widget.remove_css_class(CSS.formSent);
    this.#send.update(this.#open, sent, note);
    this.#note.label = note;
    this.#note.visible = note !== '';
  }

  #calculate(): void {
    this.#results(this.#draft).forEach((result, index) => {
      this.#shown[index]!.label = shownAmount(result, this.#block.results[index]!.unit);
    });
  }
}

function buildSlider(
  slider: Slider,
  start: string,
  change: (value: string) => void,
  hold: (moving: boolean) => void,
): Row {
  const box = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, cssClasses: [CSS.formField] });
  // By the longest it can get, or the card would jump while the slider is moved.
  const longest = Math.max(
    ...[slider.min, slider.min + slider.step, slider.max, slider.max - slider.step].map(
      (value) => shownSlider(slider, String(nearestStep(slider, value))).length,
    ),
  );
  const beside = longest <= VALUE_BESIDE_CHARS;
  const head = beside ? new Gtk.Box({ spacing: 12 }) : new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL });
  const label = words(slider.label);
  label.hexpand = true;
  const amount = words('', 'numeric');
  amount.valign = Gtk.Align.END;
  amount.xalign = 1;
  amount.wrap = !beside;
  head.append(label);
  head.append(amount);
  box.append(head);

  const { min: lower, max: upper, step } = slider;
  const scale = new Gtk.Scale({
    adjustment: new Gtk.Adjustment({
      lower,
      upper,
      stepIncrement: step,
      pageIncrement: Math.max(step, nearestStep(slider, lower + (upper - lower) / 10) - lower),
      value: Number(start),
    }),
    drawValue: false,
    hexpand: true,
    cssClasses: [CSS.slider],
  });
  scale.update_property([Gtk.AccessibleProperty.LABEL], [slider.label]);
  let now = '';
  const show = (value: string): void => {
    now = value;
    amount.label = shownSlider(slider, value);
    scale.update_property([Gtk.AccessibleProperty.VALUE_TEXT], [amount.label]);
  };
  show(start);
  scale.connect('value-changed', () => {
    const nearest = nearestStep(slider, scale.get_value());
    if (nearest !== scale.get_value()) return scale.set_value(nearest);
    if (String(nearest) === now) return;
    show(String(nearest));
    change(now);
  });
  withoutWheel(scale);
  moveByPointer(scale, hold);
  box.append(scale);
  return { box, set: (value) => scale.set_value(Number(value)) };
}

function moveByPointer(scale: Gtk.Scale, hold: (moving: boolean) => void): void {
  switchOff(scale, Gtk.Gesture);
  const drag = new Gtk.GestureDrag();
  const { adjustment } = scale;
  /** How much one pixel is, and where the knob can go. */
  const track = (): { readonly from: number; readonly perPixel: number } => {
    const area = scale.get_range_rect();
    const [start, end] = scale.get_slider_range();
    const knob = end - start;
    const span = adjustment.upper - adjustment.lower;
    return { from: area.x + knob / 2, perPixel: span / Math.max(1, area.width - knob) };
  };
  const mirrored = (): boolean => scale.get_direction() === Gtk.TextDirection.RTL;
  const jump = (x: number): void => {
    const { from, perPixel } = track();
    const way = (x - from) * perPixel;
    scale.set_value(mirrored() ? adjustment.upper - way : adjustment.lower + way);
  };
  let touch = false;
  let moving = false;
  let before = 0;
  const begin = (): void => {
    moving = true;
    hold(true);
    drag.set_state(Gtk.EventSequenceState.CLAIMED);
  };
  const stop = (): void => {
    if (moving) hold(false);
    moving = false;
  };
  drag.connect('drag-begin', (_drag, x) => {
    touch = drag.get_device()?.get_source() === Gdk.InputSource.TOUCHSCREEN;
    before = scale.get_value();
    if (touch) return;
    begin();
    jump(x);
  });
  drag.connect('drag-update', (_drag, dx, dy) => {
    if (!moving) {
      const intent = touchIntent(dx, dy);
      if (intent === 'scroll') drag.set_state(Gtk.EventSequenceState.DENIED);
      if (intent !== 'slide') return;
      begin();
    }
    if (!touch) return jump((drag.get_start_point()[1] ?? 0) + dx);
    // From where it was: the finger need not hit the knob, and covers it when it does.
    scale.set_value(before + dx * track().perPixel * (mirrored() ? -1 : 1));
  });
  drag.connect('drag-end', (_drag, dx, dy) => {
    // A tap beside the knob means that place.
    if (touch && !moving && touchIntent(dx, dy) === 'wait') jump((drag.get_start_point()[1] ?? 0) + dx);
    stop();
  });
  drag.connect('cancel', stop);
  // A row can go away under the finger.
  scale.connect('unmap', stop);
  scale.add_controller(drag);
}
