/**
 * An agent's question to the person (`lotsman_ask_person`, ADR 0032) as a card in the transcript.
 *
 * The card shows the question, its context, one button per offered choice and a text field for an
 * answer of the person's own. It stays where it was asked: once answered it says what the answer was and
 * where it was given, so the conversation still reads as it happened. **No button is the default and
 * none takes the focus**: a stray Enter in the composer must not pick a choice. Nothing here decides
 * what an answer means; `readAskAnswer` and `askResult` in `@lotsman/core` do.
 */
import Gtk from '@girs/gtk-4.0';
import Pango from '@girs/pango-1.0';

import { _, fmt, type AskAnswer, type PersonAsk } from '@lotsman/core';

import type { CardHost } from './permission-card.ts';
import { CSS } from './css.ts';

function wrapped(label: string, cssClasses: readonly string[]): Gtk.Label {
  return new Gtk.Label({
    label,
    useMarkup: false,
    xalign: 0,
    wrap: true,
    wrapMode: Pango.WrapMode.WORD_CHAR,
    selectable: true,
    cssClasses: [...cssClasses],
  });
}

/** How the card ended: an answer (and the device it came from, when not this one), or none. */
export type AskEnd = { readonly answer: AskAnswer; readonly where: string | null } | { readonly why: string };

function head(card: Gtk.Box, ask: PersonAsk): void {
  const top = new Gtk.Box({ orientation: Gtk.Orientation.HORIZONTAL, spacing: 10 });
  top.append(new Gtk.Image({ iconName: 'dialog-question-symbolic', pixelSize: 16, cssClasses: ['accent'] }));
  top.append(
    new Gtk.Label({ label: _('The agent asks you'), xalign: 0, hexpand: true, cssClasses: [CSS.toolTitle] }),
  );
  card.append(top);
  card.append(wrapped(ask.question, []));
  if (ask.context !== null) card.append(wrapped(ask.context, [CSS.dim, 'caption']));
}

/** The open card: choices, a text field, and "Send". `onAnswer` gets the picked or typed answer. */
export function buildAskCard(ask: PersonAsk, onAnswer: (answer: AskAnswer) => void): Gtk.Box {
  const card = new Gtk.Box({
    orientation: Gtk.Orientation.VERTICAL,
    spacing: 8,
    cssClasses: ['card', CSS.toolCard, CSS.confirmCard],
  });
  head(card, ask);
  if (ask.choices.length > 0) {
    const choices = new Gtk.FlowBox({
      selectionMode: Gtk.SelectionMode.NONE,
      columnSpacing: 8,
      rowSpacing: 8,
      maxChildrenPerLine: 3,
      homogeneous: false,
    });
    for (const choice of ask.choices) {
      const button = new Gtk.Button({ label: choice, tooltipText: choice });
      button.set_focus_on_click(false);
      (button.get_child() as Gtk.Label | null)?.set_ellipsize(Pango.EllipsizeMode.END);
      button.connect('clicked', () => onAnswer({ text: choice, choice: true }));
      choices.append(button);
    }
    card.append(choices);
  }
  const row = new Gtk.Box({ orientation: Gtk.Orientation.HORIZONTAL, spacing: 8 });
  const entry = new Gtk.Entry({
    hexpand: true,
    placeholderText: ask.choices.length > 0 ? _('Or answer in your own words') : _('Your answer'),
  });
  const send = new Gtk.Button({ label: _('Send'), sensitive: false });
  send.set_focus_on_click(false);
  const submit = (): void => {
    const text = entry.get_text().trim();
    if (text !== '') onAnswer({ text, choice: false });
  };
  entry.connect('changed', () => send.set_sensitive(entry.get_text().trim() !== ''));
  entry.connect('activate', submit);
  send.connect('clicked', submit);
  row.append(entry);
  row.append(send);
  card.append(row);
  return card;
}

/** The closed card: the question and what became of it. */
export function fillAskCardEnd(card: Gtk.Box, ask: PersonAsk, end: AskEnd): void {
  for (let child = card.get_first_child(); child !== null; child = card.get_first_child()) card.remove(child);
  head(card, ask);
  if ('answer' in end) {
    card.append(wrapped(fmt(_('Answer: {answer}'), { answer: end.answer.text }), []));
    if (end.where !== null)
      card.append(wrapped(fmt(_('Answered on {device}'), { device: end.where }), [CSS.dim, 'caption']));
  } else {
    card.append(wrapped(_('Not answered'), [CSS.dim]));
  }
}

/** The open asks of one chat. */
export class AskCards {
  readonly #host: CardHost;
  readonly #open = new Map<number, { readonly ask: PersonAsk; readonly finish: (end: AskEnd) => void }>();
  #next = 0;

  constructor(host: CardHost) {
    this.#host = host;
  }

  get open(): number {
    return this.#open.size;
  }

  /** The one that has waited longest. */
  get first(): PersonAsk | null {
    return this.#open.values().next().value?.ask ?? null;
  }

  /** Show `ask`; the promise ends with the first answer, here or through `settle`. */
  show(ask: PersonAsk): {
    readonly done: Promise<AskEnd>;
    readonly card: Gtk.Widget;
    settle(end: AskEnd): void;
  } {
    const key = this.#next++;
    let finish: (end: AskEnd) => void = () => {};
    const card = buildAskCard(ask, (answer) => finish({ answer, where: null }));
    const done = new Promise<AskEnd>((resolve) => {
      this.#host.addCard(card);
      finish = (end) => {
        if (!this.#open.delete(key)) return;
        fillAskCardEnd(card, ask, end);
        resolve(end);
      };
      this.#open.set(key, { ask, finish: (end) => finish(end) });
    });
    return { done, card, settle: (end) => finish(end) };
  }

  /** The chat goes: every open ask ends unanswered. */
  close(why: string): void {
    for (const { finish } of Array.from(this.#open.values())) finish({ why });
  }
}
