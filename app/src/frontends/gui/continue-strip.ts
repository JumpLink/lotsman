/**
 * The strip about interrupted sessions (ADR 0045): that they go on, with a way to stop them all; after a
 * quit, the offer to go on; and the one question about Auto. It draws `ContinueView` and reports taps.
 *
 * **Never a `Gio.Action`.** A window's actions are on the session bus, where an agent could activate them;
 * the Auto question grants something, so only its own buttons answer it. No button there is suggested
 * and none takes the focus (guardrail 2).
 */

import Gtk from '@girs/gtk-4.0';
import Pango from '@girs/pango-1.0';

import type { ContinueView } from '../../core/continue-sessions.ts';
import { _, _n, fmt } from '../../i18n.ts';
import { CSS } from './css.ts';

export interface ContinueStripActions {
  readonly onContinue: () => void;
  readonly onDecline: () => void;
  readonly onStop: () => void;
  readonly onDismiss: () => void;
  readonly onAuto: (yes: boolean) => void;
}

/** One card: text over its buttons, so it holds at the phone's 360 px. */
class Card {
  readonly widget = new Gtk.Box({
    orientation: Gtk.Orientation.VERTICAL,
    spacing: 8,
    cssClasses: ['card', CSS.continueCard],
    visible: false,
  });
  readonly #title = new Gtk.Label({ xalign: 0, wrap: true, cssClasses: ['heading'] });
  readonly #body = new Gtk.Label({
    xalign: 0,
    wrap: true,
    wrapMode: Pango.WrapMode.WORD_CHAR,
    cssClasses: ['caption'],
  });

  /** `stacked`: one button per row, for labels a narrow sidebar would cut off side by side. */
  constructor(buttons: readonly Gtk.Button[], stacked = false) {
    const row = new Gtk.Box({
      orientation: stacked ? Gtk.Orientation.VERTICAL : Gtk.Orientation.HORIZONTAL,
      spacing: 8,
      homogeneous: true,
    });
    for (const button of buttons) row.append(button);
    for (const child of [this.#title, this.#body, row]) this.widget.append(child);
  }

  /** `null` hides it. */
  show(text: { readonly title: string; readonly body: string } | null): void {
    this.widget.visible = text !== null;
    if (!text) return;
    if (this.#title.label !== text.title) this.#title.label = text.title;
    if (this.#body.label !== text.body) this.#body.label = text.body;
    this.#body.visible = text.body !== '';
  }
}

function button(label: string, onClicked: () => void, focusOnClick = true): Gtk.Button {
  const made = new Gtk.Button({ label, focusOnClick, canShrink: true });
  made.connect('clicked', onClicked);
  return made;
}

export class ContinueStrip {
  readonly widget = new Gtk.Box({
    orientation: Gtk.Orientation.VERTICAL,
    spacing: 8,
    marginTop: 8,
    marginBottom: 8,
    marginStart: 8,
    marginEnd: 8,
    visible: false,
  });
  readonly #offer: Card;
  readonly #progress: Card;
  readonly #auto: Card;

  constructor(actions: ContinueStripActions) {
    this.#offer = new Card(
      [button(_('Not Now'), actions.onDecline), button(_('Continue All'), actions.onContinue)],
      true,
    );
    this.#progress = new Card([button(_('Stop All'), actions.onStop), button(_('OK'), actions.onDismiss)]);
    this.#auto = new Card(
      [
        button(_('Stay in Manual'), () => actions.onAuto(false), false),
        button(_('Use Auto'), () => actions.onAuto(true), false),
      ],
      true,
    );
    for (const card of [this.#auto, this.#offer, this.#progress]) this.widget.append(card.widget);
  }

  show(view: ContinueView): void {
    this.#offer.show(view.offered > 0 ? offerText(view.offered) : null);
    this.#progress.show(view.progress ? progressText(view.progress) : null);
    this.#auto.show(view.auto ? autoText(view.auto) : null);
    this.widget.visible = view.offered > 0 || view.progress !== null || view.auto !== null;
  }
}

const offerText = (count: number) => ({
  title: fmt(_n('{count} session was interrupted', '{count} sessions were interrupted', count), { count }),
  body: _('They were still working when you quit Lotsman.'),
});

const progressText = ({ started, total, shortOfMemory }: NonNullable<ContinueView['progress']>) => ({
  title: fmt(
    _n('Going on with {count} interrupted session', 'Going on with {count} interrupted sessions', total),
    {
      count: total,
    },
  ),
  body:
    started >= total
      ? ''
      : shortOfMemory
        ? fmt(_('{started} of {total} started. The next one waits for free memory.'), { started, total })
        : fmt(_('{started} of {total} started'), { started, total }),
});

const autoText = (titles: readonly string[]) => ({
  title: fmt(
    _n(
      '{count} session ran in Auto. Continue it in Auto?',
      '{count} sessions ran in Auto. Continue them in Auto?',
      titles.length,
    ),
    { count: titles.length },
  ),
  body: titles.join(' · '),
});
