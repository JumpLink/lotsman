/**
 * The form of a fragment (ADR 0065): one field below the other, and "Send", which gives all of them as one message.
 *
 * **No libadwaita rows.** Their titles are cut off on a narrow window, and an agent's label can be 80 characters
 * long. Here the label stands over its field and wraps, which also reads the same at every width.
 *
 * **Nothing is filled in or corrected in silence.** What is missing or wrong is said at its field when the person
 * sends, and nothing goes out. That is why a number is an entry with two buttons and not a `Gtk.SpinButton`, which
 * makes 14 of a typed 99 and changes under the wheel of a mouse that only scrolls the chat.
 *
 * **The calendar opens in the card**, not in a popover: Escape would close that and stop the agent as well.
 *
 * What was typed is in `draft`, which is the transcript's: it drops rows that are far from the view.
 */

import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';
import Pango from '@girs/pango-1.0';

import {
  _,
  firstDay,
  fmt,
  FORM_TEXT_MAX,
  shownFieldValue,
  startValue,
  steppedValue,
  SWITCH_OFF,
  SWITCH_ON,
  typedValue,
  type FormBlock,
  type FormField,
} from '@lotsman/core';

import { CSS } from './css.ts';
import { AnswerButton, answerNote, noteOf, type AnswerState } from './fragment-buttons.ts';

type Of<T extends FormField['type']> = Extract<FormField, { type: T }>;

/** What stands in each field, as the person typed it. */
export type FormDraft = string[];

export const startDraft = ({ fields }: FormBlock): FormDraft =>
  fields.map((field) => shownDraft(field, startValue(field)));

/** A day stays as it is stored: nobody types it. */
const shownDraft = (field: FormField, value: string): string =>
  field.type === 'date' ? value : shownFieldValue(field, value);

interface Control {
  readonly widget: Gtk.Widget;
  /** What gets the focus, and says to a screen reader what is wrong. */
  readonly input: Gtk.Widget;
  set(typed: string): void;
}

interface Row {
  readonly field: FormField;
  readonly box: Gtk.Box;
  readonly control: Control;
  readonly problem: Gtk.Label;
}

export class FragmentForm {
  readonly widget = new Gtk.Box({
    orientation: Gtk.Orientation.VERTICAL,
    spacing: 14,
    accessibleRole: Gtk.AccessibleRole.FORM,
    cssClasses: [CSS.fragmentInset],
  });
  readonly #rows: readonly Row[];
  readonly #draft: FormDraft;
  readonly #send = new AnswerButton(_('Send'));
  readonly #note = answerNote();
  readonly #reveal: (field: Gtk.Widget) => void;
  #open = true;

  constructor(
    { fields }: FormBlock,
    title: string,
    draft: FormDraft,
    onAnswer: (values: readonly string[]) => void,
    /** Bring a field into view that needs the person. */
    reveal: (field: Gtk.Widget) => void,
  ) {
    this.#reveal = reveal;
    this.#draft = draft;
    this.widget.update_property([Gtk.AccessibleProperty.LABEL], [title]);
    this.#rows = fields.map((field, index) => {
      const row = this.#buildRow(field, index);
      this.widget.append(row.box);
      return row;
    });
    this.#send.widget.halign = Gtk.Align.START;
    this.#send.widget.connect('clicked', () => {
      const values = this.#open ? this.#read() : null;
      if (values) onAnswer(values);
    });
    this.widget.append(this.#send.widget);
    this.widget.append(this.#note);
  }

  update(state: AnswerState): void {
    this.#open = state.kind === 'open';
    const note = noteOf(state);
    const sent = state.kind === 'answered' || state.kind === 'waiting';
    if (sent)
      this.#rows.forEach(({ field, control }, index) => {
        this.#draft[index] = shownDraft(field, state.values[index] ?? '');
        control.set(this.#draft[index]);
      });
    for (const row of this.#rows) {
      row.box.sensitive = this.#open;
      if (!this.#open) say(row, '');
    }
    if (sent) this.widget.add_css_class(CSS.formSent);
    else this.widget.remove_css_class(CSS.formSent);
    this.#send.update(this.#open, sent, note);
    this.#note.label = note;
    this.#note.visible = note !== '';
  }

  /** The values, or `null` after the first field that needs the person has the focus. */
  #read(): readonly string[] | null {
    const values: string[] = [];
    let first: Row | null = null;
    this.#rows.forEach((row, index) => {
      const read = typedValue(row.field, this.#draft[index] ?? '');
      say(row, 'problem' in read ? read.problem : '');
      if ('value' in read) values.push(read.value);
      else first ??= row;
    });
    const wrong = first as Row | null;
    if (wrong === null) return values;
    wrong.control.input.grab_focus();
    this.#reveal(wrong.box);
    return null;
  }

  #buildRow(field: FormField, index: number): Row {
    const box = new Gtk.Box({
      orientation: Gtk.Orientation.VERTICAL,
      spacing: 4,
      cssClasses: [CSS.formField],
    });
    const optional = 'optional' in field && field.optional === true;
    const label = words(optional ? fmt(_('{label} (optional)'), { label: field.label }) : field.label);
    const problem = words('', 'caption', CSS.formProblem);
    problem.visible = false;
    const typed = this.#draft[index] ?? '';
    const change = (now: string): void => {
      this.#draft[index] = now;
      if (problem.visible) say(row, '');
    };
    const control = buildControl(field, typed, change);
    control.input.update_property(
      [Gtk.AccessibleProperty.LABEL, Gtk.AccessibleProperty.DESCRIPTION],
      [label.label, field.note ?? ''],
    );
    const head = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL });
    head.append(label);
    if (field.note !== undefined) head.append(words(field.note, CSS.dim, 'caption'));
    if (field.type === 'switch') {
      // What it switches, and the switch at its end, as everywhere.
      const line = new Gtk.Box({ spacing: 12 });
      head.hexpand = true;
      head.valign = Gtk.Align.CENTER;
      line.append(head);
      line.append(control.widget);
      box.append(line);
    } else {
      box.append(head);
      box.append(control.widget);
    }
    box.append(problem);
    const row: Row = { field, box, control, problem };
    return row;
  }
}

function say({ control, problem, field }: Row, what: string): void {
  problem.label = what;
  problem.visible = what !== '';
  if (what === '') control.input.remove_css_class('error');
  else if (control.input instanceof Gtk.Entry) control.input.add_css_class('error');
  control.input.update_property([Gtk.AccessibleProperty.DESCRIPTION], [what || (field.note ?? '')]);
  control.input.update_state(
    [Gtk.AccessibleState.INVALID],
    [what === '' ? Gtk.AccessibleInvalidState.FALSE : Gtk.AccessibleInvalidState.TRUE],
  );
}

function buildControl(field: FormField, typed: string, change: (typed: string) => void): Control {
  switch (field.type) {
    case 'text':
      return entry(typed, change);
    case 'number':
      return numberControl(field, typed, change);
    case 'choice':
      return choiceControl(field, typed, change);
    case 'date':
      return dateControl(field, typed, change);
    case 'switch': {
      const input = new Gtk.Switch({ active: typed === SWITCH_ON, valign: Gtk.Align.CENTER });
      input.connect('notify::active', () => change(input.active ? SWITCH_ON : SWITCH_OFF));
      return { widget: input, input, set: (value) => void (input.active = value === SWITCH_ON) };
    }
  }
}

function entry(typed: string, change: (typed: string) => void): Control & { readonly input: Gtk.Entry } {
  const input = new Gtk.Entry({
    text: typed,
    maxLength: FORM_TEXT_MAX,
    hexpand: true,
    // Else its natural width would be the least one of the card.
    widthChars: 4,
    cssClasses: [CSS.formEntry],
  });
  input.connect('changed', () => change(input.text));
  return {
    widget: input,
    input,
    set: (value) => {
      if (input.text !== value) input.text = value;
    },
  };
}

function numberControl(field: Of<'number'>, typed: string, change: (typed: string) => void): Control {
  const { input, set } = entry(typed, change);
  input.inputPurpose = Gtk.InputPurpose.NUMBER;
  input.maxLength = 20;
  const box = new Gtk.Box({ spacing: 6 });
  box.append(input);
  const step = (iconName: string, name: string, direction: 1 | -1): void => {
    const button = new Gtk.Button({ iconName, tooltipText: name, cssClasses: [CSS.formStep] });
    button.update_property([Gtk.AccessibleProperty.LABEL], [`${field.label}: ${name}`]);
    button.connect('clicked', () => {
      const read = typedValue({ ...field, optional: true, min: undefined, max: undefined }, input.text);
      // From what is no number there is no next one; "Send" says so.
      if ('value' in read) input.text = shownFieldValue(field, steppedValue(field, read.value, direction));
    });
    box.append(button);
  };
  step('list-remove-symbolic', _('Less'), -1);
  step('list-add-symbolic', _('More'), 1);
  return { widget: box, input, set };
}

function choiceControl(field: Of<'choice'>, typed: string, change: (typed: string) => void): Control {
  const box = new Gtk.Box({
    orientation: Gtk.Orientation.VERTICAL,
    accessibleRole: Gtk.AccessibleRole.RADIO_GROUP,
  });
  const values = field.optional ? [...field.options, ''] : field.options;
  let first: Gtk.CheckButton | null = null;
  const buttons = values.map((value) => {
    const name = value === '' ? _('No answer') : value;
    const label = words(name, ...(value === '' ? [CSS.dim] : []));
    // Else a short one breaks: the button measures its words, but does not give them the room there is.
    label.hexpand = true;
    const button = new Gtk.CheckButton({
      child: label,
      active: value === typed,
      cssClasses: [CSS.formOption],
    });
    button.update_property([Gtk.AccessibleProperty.LABEL], [name]);
    button.set_group(first);
    first ??= button;
    button.connect('toggled', () => {
      if (button.active) change(value);
    });
    box.append(button);
    return button;
  });
  return {
    widget: box,
    input: buttons[0]!,
    set: (value) => buttons.forEach((button, index) => (button.active = values[index] === value)),
  };
}

function dateControl(field: Of<'date'>, typed: string, change: (typed: string) => void): Control {
  let now = typed;
  let calendar: Gtk.Calendar | null = null;
  let showing = false;
  const face = words('');
  const input = new Gtk.ToggleButton({ hexpand: true, cssClasses: [CSS.fragmentButton] });
  const line = new Gtk.Box({ spacing: 6 });
  const inside = new Gtk.Box({ spacing: 8 });
  inside.append(new Gtk.Image({ iconName: 'x-office-calendar-symbolic' }));
  inside.append(face);
  input.child = inside;
  line.append(input);
  const clear = new Gtk.Button({
    iconName: 'edit-clear-symbolic',
    tooltipText: _('Leave empty'),
    cssClasses: [CSS.formStep],
  });
  clear.update_property([Gtk.AccessibleProperty.LABEL], [`${field.label}: ${_('Leave empty')}`]);
  if (field.optional) line.append(clear);
  const box = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 6 });
  box.append(line);

  const show = (value: string): void => {
    now = value;
    face.label = value === '' ? _('Choose a day') : shownFieldValue(field, value);
    input.update_property([Gtk.AccessibleProperty.VALUE_TEXT], [face.label]);
    clear.sensitive = value !== '';
  };
  show(typed);
  clear.connect('clicked', () => {
    show('');
    change('');
    input.grab_focus();
  });
  const choose = (): void => {
    if (showing) return;
    show(calendar?.get_date().format('%Y-%m-%d') ?? '');
    change(now);
  };
  input.connect('toggled', () => {
    if (calendar === null) {
      calendar = new Gtk.Calendar({ halign: Gtk.Align.START, cssClasses: ['view', CSS.formCalendar] });
      withoutWheel(calendar);
      calendar.connect('notify::date', choose);
      box.append(calendar);
    }
    calendar.visible = input.active;
    if (!input.active) return;
    const today = GLib.DateTime.new_now_local().format('%Y-%m-%d') ?? '';
    const [year = 0, month = 0, day = 0] = (now || firstDay(field, today)).split('-').map(Number);
    showing = true;
    calendar.set_date(GLib.DateTime.new_local(year, month, day, 12, 0, 0)!);
    showing = false;
    // A calendar always has a day marked, and pressing that one says nothing. So the marked one is the chosen one.
    if (now === '') choose();
  });
  return {
    widget: box,
    input,
    set: (value) => {
      input.active = false;
      show(value);
    },
  };
}

/** The wheel scrolls the chat, also when the pointer comes over this on the way. */
export function withoutWheel(widget: Gtk.Widget): void {
  switchOff(widget, Gtk.EventControllerScroll);
}

/** Switch off what `widget` itself does with one kind of input. */
export function switchOff(
  widget: Gtk.Widget,
  kind: typeof Gtk.EventControllerScroll | typeof Gtk.Gesture,
): void {
  const controllers = widget.observe_controllers();
  for (let index = 0; index < controllers.get_n_items(); index++) {
    const one = controllers.get_item(index);
    if (one instanceof kind) (one as Gtk.EventController).propagationPhase = Gtk.PropagationPhase.NONE;
  }
}

export const words = (label: string, ...cssClasses: string[]): Gtk.Label =>
  new Gtk.Label({
    label,
    useMarkup: false,
    wrap: true,
    wrapMode: Pango.WrapMode.WORD_CHAR,
    xalign: 0,
    cssClasses,
  });
