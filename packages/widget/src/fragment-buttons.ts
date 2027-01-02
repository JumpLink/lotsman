/**
 * The buttons of a fragment (ADR 0065 point 4) and what became of them: open, waiting in the queue, answered, or off
 * with the reason.
 *
 * **They look like nothing more than they are.** A tap sends the words on the button as a message of the person's. No
 * button has the accent colour or red, none is a default, and none takes the focus when it arrives.
 *
 * **What was chosen stays where it was**, with a mark, and keeps the focus: whoever pressed it with the keyboard is
 * not thrown out of the chat. The state comes from the transcript and the queue (`transcript-view.ts`), never from
 * the press itself.
 */

import Adw from '@girs/adw-1';
import Gtk from '@girs/gtk-4.0';
import Pango from '@girs/pango-1.0';

import { _, type ButtonsBlock } from '@lotsman/core';

import { CSS } from './css.ts';

export type AnswerState =
  | { readonly kind: 'open' }
  /** On its way, or in the chat already. */
  | { readonly kind: 'answered'; readonly values: readonly string[] }
  /** In the queue: until the running turn ends, or after a reset until the person sends it. */
  | { readonly kind: 'waiting'; readonly values: readonly string[] }
  /** The person cannot write here. */
  | { readonly kind: 'closed'; readonly reason: string };

/** A button that answers: a mark and its words. */
export class AnswerButton {
  readonly widget: Gtk.Button;
  readonly #mark = new Gtk.Image({ iconName: 'object-select-symbolic', visible: false });

  constructor(value: string) {
    const words = new Gtk.Label({
      label: value,
      useMarkup: false,
      wrap: true,
      wrapMode: Pango.WrapMode.WORD_CHAR,
      xalign: 0,
    });
    const face = new Gtk.Box({ spacing: 6 });
    face.append(this.#mark);
    face.append(words);
    this.widget = new Gtk.Button({ child: face, cssClasses: [CSS.fragmentButton] });
    this.widget.update_property([Gtk.AccessibleProperty.LABEL], [value]);
  }

  /** The chosen one says so and does nothing more. Not `canTarget`: GTK takes the focus away with it. */
  update(open: boolean, chosen: boolean, note: string): void {
    this.#mark.visible = chosen;
    this.widget.sensitive = open || chosen;
    this.widget.update_property([Gtk.AccessibleProperty.DESCRIPTION], [chosen ? note : '']);
  }
}

/** What became of the answer, under what it is given with. */
export const answerNote = (): Gtk.Label =>
  new Gtk.Label({
    useMarkup: false,
    wrap: true,
    wrapMode: Pango.WrapMode.WORD_CHAR,
    xalign: 0,
    visible: false,
    cssClasses: [CSS.dim, 'caption'],
  });

export class FragmentButtons {
  readonly widget = new Gtk.Box({
    orientation: Gtk.Orientation.VERTICAL,
    spacing: 8,
    accessibleRole: Gtk.AccessibleRole.GROUP,
    cssClasses: [CSS.fragmentInset],
  });
  readonly #choices: ReadonlyMap<string, AnswerButton>;
  readonly #note = answerNote();
  #open = true;

  constructor({ items }: ButtonsBlock, title: string, onAnswer: (values: readonly string[]) => void) {
    this.widget.update_property([Gtk.AccessibleProperty.LABEL], [title]);
    const row = new Adw.WrapBox({ childSpacing: 8, lineSpacing: 8 });
    this.#choices = new Map(items.map((value) => [value, new AnswerButton(value)]));
    for (const [value, { widget }] of this.#choices) {
      widget.connect('clicked', () => {
        if (this.#open) onAnswer([value]);
      });
      row.append(widget);
    }
    this.widget.append(row);
    this.widget.append(this.#note);
  }

  update(state: AnswerState): void {
    this.#open = state.kind === 'open';
    const note = noteOf(state);
    const chosen = state.kind === 'answered' || state.kind === 'waiting' ? state.values : [];
    for (const [value, button] of this.#choices) button.update(this.#open, chosen.includes(value), note);
    this.#note.label = note;
    this.#note.visible = note !== '';
  }
}

export function noteOf(state: AnswerState): string {
  switch (state.kind) {
    case 'open':
      return '';
    case 'answered':
      return _('Answered');
    case 'waiting':
      return _('Waiting to be sent');
    case 'closed':
      return state.reason;
  }
}
