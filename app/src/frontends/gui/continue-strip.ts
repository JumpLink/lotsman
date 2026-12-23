/**
 * The strip about interrupted sessions (ADR 0045): that they go on, with a way to stop them all; after a
 * quit, the offer to go on; the one question about Auto; and a question that was lost with its session. It draws `ContinueView` and reports taps.
 *
 * **Never a `Gio.Action`.** A window's actions are on the session bus, where an agent could activate them;
 * the Auto question grants something, so only its own buttons answer it. No button there is suggested
 * and none takes the focus (guardrail 2).
 */

import Gtk from '@girs/gtk-4.0';
import Pango from '@girs/pango-1.0';

import { createFolderLabel } from '@lotsman/core';

import type { ContinueView } from '../../core/continue-sessions.ts';
import { _, _n, fmt } from '../../i18n.ts';
import { CSS } from './css.ts';

export interface ContinueStripActions {
  readonly onContinue: () => void;
  readonly onDecline: () => void;
  readonly onStop: () => void;
  readonly onDismiss: () => void;
  /** `always`: also after every later restart. */
  readonly onAuto: (answer: 'no' | 'yes' | 'always') => void;
  readonly onOpenLost: (id: string) => void;
  readonly onDismissLost: (id: string) => void;
  /** Create the folder of that session again and go on with it. */
  readonly onFolderLost: (id: string) => void;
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

  /**
   * `stacked`: one button per row, for labels a narrow sidebar would cut off side by side. `first` has a row of
   * its own above the others.
   */
  constructor(buttons: readonly Gtk.Button[], stacked = false, first?: Gtk.Button) {
    const row = new Gtk.Box({
      orientation: stacked ? Gtk.Orientation.VERTICAL : Gtk.Orientation.HORIZONTAL,
      spacing: 8,
      homogeneous: true,
    });
    for (const button of buttons) row.append(button);
    for (const child of [this.#title, this.#body, ...(first ? [first] : []), row]) this.widget.append(child);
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
  readonly #lost: Card;
  readonly #lostFolder: Gtk.Button;
  /** Whose question the card shows. */
  #lostId = '';

  readonly #overChat: boolean;

  /** `overChat`: it stands over a conversation, where there is room for one thing to decide, not two. */
  constructor(actions: ContinueStripActions, overChat = false) {
    this.#overChat = overChat;
    this.#offer = new Card(
      [button(_('Not Now'), actions.onDecline), button(_('Continue All'), actions.onContinue)],
      true,
    );
    this.#progress = new Card(
      [button(_('Stop All'), actions.onStop), button(_('OK'), actions.onDismiss)],
      true,
    );
    this.#auto = new Card(
      [
        button(_('Stay in Manual'), () => actions.onAuto('no'), false),
        button(_('Use Auto'), () => actions.onAuto('yes'), false),
        button(_('Always'), () => actions.onAuto('always'), false),
      ],
      true,
    );
    this.#lostFolder = button(createFolderLabel(), () => actions.onFolderLost(this.#lostId));
    // The sidebar is too narrow for it on one line.
    const label = this.#lostFolder.get_child();
    if (label instanceof Gtk.Label)
      label.set({ ellipsize: Pango.EllipsizeMode.NONE, wrap: true, justify: Gtk.Justification.CENTER });
    this.#lost = new Card(
      [
        button(_('Dismiss'), () => actions.onDismissLost(this.#lostId)),
        button(_('Open'), () => actions.onOpenLost(this.#lostId)),
      ],
      false,
      this.#lostFolder,
    );
    for (const card of [this.#auto, this.#offer, this.#lost, this.#progress]) this.widget.append(card.widget);
  }

  show(view: ContinueView): void {
    this.#offer.show(view.offered > 0 ? offerText(view.offered, view.offeredAuto) : null);
    this.#progress.show(view.progress ? progressText(view.progress) : null);
    this.#auto.show(view.auto ? autoText(view.auto) : null);
    const busy = this.#overChat && (view.auto !== null || view.offered > 0);
    const [lost] = busy ? [] : view.lost;
    this.#lostId = lost?.id ?? '';
    this.#lostFolder.visible = lost?.folder === true;
    this.#lost.show(lost ? lostText(lost, view.lost.length - 1) : null);
    this.widget.visible =
      view.offered > 0 || view.progress !== null || view.auto !== null || lost !== undefined;
  }
}

/** One at a time: with ten of them the list below would be pushed off a phone's screen. */
const lostText = ({ title, asked, why, folder }: ContinueView['lost'][number], more: number) => ({
  title: fmt(_('A question from “{title}” was not answered'), { title }),
  body: [
    fmt(_('It had asked: {question}'), { question: asked }),
    why,
    ...(folder ? [_('Lotsman can create it again, but it will be empty.')] : []),
    ...(more > 0
      ? [
          fmt(_n('{count} more question after this one', '{count} more questions after this one', more), {
            count: more,
          }),
        ]
      : []),
  ].join('\n'),
});

const offerText = (count: number, auto: boolean) => ({
  title: fmt(_n('{count} session was interrupted', '{count} sessions were interrupted', count), { count }),
  body: [
    _('They were still working when you quit Lotsman.'),
    ...(auto ? [_('Those that ran in Auto go on in Auto.')] : []),
  ].join(' '),
});

const progressText = ({ started, total, shortOfMemory, auto }: NonNullable<ContinueView['progress']>) => ({
  title: fmt(
    _n('Going on with {count} interrupted session', 'Going on with {count} interrupted sessions', total),
    {
      count: total,
    },
  ),
  body: [
    ...(started >= total
      ? []
      : [
          shortOfMemory
            ? fmt(_('{started} of {total} started. The next one waits for free memory.'), { started, total })
            : fmt(_('{started} of {total} started'), { started, total }),
        ]),
    ...(auto.length > 0 ? [fmt(_('In Auto, as before: {titles}'), { titles: auto.join(' · ') })] : []),
  ].join('\n'),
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
  body: [
    titles.join(' · '),
    _('“Always” does the same after every restart. You can change it in Preferences.'),
  ].join('\n'),
});
